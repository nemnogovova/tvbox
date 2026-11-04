import { EventEmitter } from 'node:events';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AndroidApp, AndroidHardware, AndroidMedia, AndroidState, NavKey } from '@tvbox/shared';

/**
 * Android with Google Play on the TV PC: Google TV (Android 14) in Google's official emulator,
 * set up by TVBox with one button and shown full screen through scrcpy. The remote drives it
 * with adb key events — D-pad, back, play / pause, typing — like YouTube in TVBox.
 *
 * Everything lives in an ASCII-only folder (C:\TVBoxAndroid): the emulator breaks on paths with
 * other letters, and Windows user names often have them.
 */

// ---------------------------------------------------------------------------------------- catalog
const REPO = 'https://dl.google.com/android/repository/';
export const IMAGE = { api: 34, tag: 'google-tv', abi: 'x86', label: 'Google TV · Android 14' };
const IMAGE_XML = `${REPO}sys-img/${IMAGE.tag}/sys-img2-3.xml`;
const IMAGE_PATH = `system-images;android-${IMAGE.api};${IMAGE.tag};${IMAGE.abi}`;
/** scrcpy (Apache-2.0, Genymobile): Android's screen in a full-screen window; ships its own adb */
export const SCRCPY = { version: '3.1', url: 'https://github.com/Genymobile/scrcpy/releases/download/v3.1/scrcpy-win64-v3.1.zip', dir: 'scrcpy-win64-v3.1' };
const PORT = 5584;
/** TVBox's helper inside Android (apps/android-helper): apps with icons, what is playing, its controls */
export const HELPER = { pkg: 'com.nemnogovova.tvbox.helper', version: 1, port: 8790, service: 'com.nemnogovova.tvbox.helper/com.nemnogovova.tvbox.helper.MediaListener' };
/** Google TV's own home screen: when it comes up, the person has left their app — TVBox takes over */
export const LAUNCHERS = /^(com\.google\.android\.apps\.tv\.launcherx|com\.google\.android\.tvlauncher|com\.android\.tv\.launcher|com\.google\.android\.leanbacklauncher)$/;
const SERIAL = `emulator-${PORT}`;
export const WINDOW_TITLE = 'TVBox Android';

export interface RepoArchive {
  url: string;
  size: number;
  sha1: string;
}

/** One package from Google's repository XML: the newest stable archive for this OS. */
export function pickPackage(xml: string, pkgPath: string, hostOs: 'windows' | 'linux' | 'macosx' | null): RepoArchive & { revision: string } | null {
  const blocks = xml.split('<remotePackage ').slice(1);
  let best: (RepoArchive & { revision: string; rank: number[] }) | null = null;
  for (const b of blocks) {
    if (!b.startsWith(`path="${pkgPath}"`)) continue;
    // stable channel only (channel-0); a package without a channel reference is stable too
    const ch = /<channelRef ref="([^"]+)"/.exec(b)?.[1];
    if (ch && ch !== 'channel-0') continue;
    // the package's own <revision> (not the <min-revision> of its dependencies)
    const revBlock = /<revision>([\s\S]*?)<\/revision>/.exec(b)?.[1] || '';
    const rev = ['major', 'minor', 'micro'].map((k) => Number(new RegExp(`<${k}>(\\d+)</${k}>`).exec(revBlock)?.[1] || 0));
    for (const a of b.split('<archive>').slice(1)) {
      const os_ = /<host-os>([^<]+)<\/host-os>/.exec(a)?.[1];
      if (hostOs && os_ && os_ !== hostOs) continue;
      if (!hostOs && os_) continue;
      const arch = /<host-arch>([^<]+)<\/host-arch>/.exec(a)?.[1];
      if (arch && arch !== 'x64') continue;
      const url = /<url>([^<]+)<\/url>/.exec(a)?.[1];
      const size = Number(/<size>(\d+)<\/size>/.exec(a)?.[1] || 0);
      const sha1 = /<checksum[^>]*>([0-9a-f]{40})<\/checksum>/.exec(a)?.[1];
      if (!url || !sha1) continue;
      if (!best || cmp(rev, best.rank) > 0) best = { url, size, sha1, revision: rev.join('.'), rank: rev };
    }
  }
  if (!best) return null;
  const { rank: _r, ...out } = best;
  return out;
}

const cmp = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// ---------------------------------------------------------------------------------------- hardware
export function assessHardware(ramBytes: number, freeDiskBytes: number, cores: number, virtualization: AndroidHardware['virtualization']): AndroidHardware {
  const ramGb = Math.round((ramBytes / 2 ** 30) * 10) / 10;
  const freeDiskGb = Math.round((freeDiskBytes / 2 ** 30) * 10) / 10;
  let blocked: string | undefined;
  if (ramGb < 5.5) blocked = `На этом компьютере ${ramGb} ГБ памяти — Android не запустится (нужно хотя бы 8 ГБ)`;
  else if (freeDiskGb < 8) blocked = `На диске свободно ${freeDiskGb} ГБ — для Android нужно хотя бы 8 ГБ`;
  // 16 GB machines report ~15.7
  return { ramGb, freeDiskGb, cores, virtualization, weak: ramGb < 15, blocked };
}

/** Memory and processors given to Android: enough for TV apps, the rest stays with TVBox and Windows. */
export function avdResources(ramGb: number, cores: number): { ramMb: number; cores: number } {
  return { ramMb: ramGb >= 15 ? 4096 : ramGb >= 7 ? 2048 : 1536, cores: Math.max(2, Math.min(4, Math.floor(cores / 2))) };
}

export function avdConfig(o: { sysdir: string; ramMb: number; cores: number }): string {
  return (
    [
      'AvdId=tvbox',
      'avd.ini.displayname=TVBox',
      'avd.ini.encoding=UTF-8',
      'PlayStore.enabled=true',
      `abi.type=${IMAGE.abi}`,
      `hw.cpu.arch=${IMAGE.abi}`,
      `hw.cpu.ncore=${o.cores}`,
      `hw.ramSize=${o.ramMb}`,
      'vm.heapSize=256',
      'disk.dataPartition.size=8G',
      // a 1080p TV: the Google TV interface is laid out for exactly this
      'hw.lcd.width=1920',
      'hw.lcd.height=1080',
      'hw.lcd.density=320',
      'hw.initialOrientation=landscape',
      'hw.keyboard=yes',
      'hw.dPad=yes',
      'hw.mainKeys=yes',
      'hw.gpu.enabled=yes',
      'hw.gpu.mode=auto',
      'hw.audioInput=no',
      'hw.camera.back=none',
      'hw.camera.front=none',
      'hw.sdCard=no',
      'hw.accelerometer=no',
      'hw.gps=no',
      'hw.battery=no',
      'showDeviceFrame=no',
      'skin.dynamic=yes',
      'skin.name=1920x1080',
      'fastboot.forceColdBoot=no',
      'fastboot.forceFastBoot=yes',
      `image.sysdir.1=${o.sysdir}`,
      `tag.id=${IMAGE.tag}`,
      'tag.display=Google TV',
    ].join('\n') + '\n'
  );
}

// ---------------------------------------------------------------------------------------- keys / text
/** Android key codes for the remote's buttons */
export const ANDROID_KEYS: Record<string, number> = {
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  enter: 23,
  back: 4,
  home: 3,
  menu: 82,
  playpause: 85,
  backspace: 67,
  search: 84,
  settings: 176,
  apps: 284, // all apps (Google TV)
  next: 87,
  previous: 88,
};

export function navToAndroid(k: NavKey): number | null {
  return ANDROID_KEYS[k] ?? null;
}

/** `adb shell input text` argument: spaces are %s, shell specials escaped. Latin only. */
export function adbText(s: string): string {
  return s
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/(["\\'`$&|;<>(){}*?!~#])/g, '\\$1')
    .replace(/ /g, '%s');
}

/** `dumpsys activity activities` → the package of the resumed activity */
export function parseResumed(out: string): string | null {
  const m = /(?:mResumedActivity|topResumedActivity|ResumedActivity)[:=]\s*ActivityRecord\{[^ ]+ [^ ]+ ([a-zA-Z][\w.]*)\//.exec(out);
  return m ? m[1] : null;
}

const KNOWN_APPS: Record<string, string> = {
  'com.android.vending': 'Google Play',
  'com.google.android.youtube.tv': 'YouTube',
  'com.google.android.youtube.tvmusic': 'YouTube Music',
  'com.spotify.tv.android': 'Spotify',
  'tv.twitch.android.app': 'Twitch',
  'tv.twitch.android.viewer': 'Twitch',
  'com.netflix.ninja': 'Netflix',
  'com.amazon.amazonvideo.livingroom': 'Prime Video',
  'com.disney.disneyplus': 'Disney+',
  'ru.kinopoisk.tv': 'Кинопоиск',
  'ru.ivi.client': 'Иви',
  'ru.okko.tv': 'Okko',
  'com.plexapp.android': 'Plex',
  'org.jellyfin.androidtv': 'Jellyfin',
  'org.videolan.vlc': 'VLC',
  'com.google.android.tvlauncher': 'Главный экран',
  'com.google.android.apps.tv.launcherx': 'Главный экран',
  'com.android.tv.settings': 'Настройки',
};
const HIDDEN_APPS = new Set(['com.google.android.tvlauncher', 'com.google.android.apps.tv.launcherx', 'com.google.android.tungsten.setupwraith', 'com.google.android.katniss', 'com.android.tv.settings']);

/** `cmd package query-activities --brief …` output → apps for the remote (known names, the rest prettified). */
export function parseLauncherApps(out: string): AndroidApp[] {
  const seen = new Set<string>();
  const apps: AndroidApp[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*([a-zA-Z][\w.]+)\/[\w.$]+\s*$/.exec(line);
    if (!m || seen.has(m[1]) || HIDDEN_APPS.has(m[1])) continue;
    seen.add(m[1]);
    apps.push({ pkg: m[1], name: KNOWN_APPS[m[1]] || prettyPackage(m[1]) });
  }
  return apps.sort((a, b) => (a.pkg === 'com.android.vending' ? -1 : b.pkg === 'com.android.vending' ? 1 : a.name.localeCompare(b.name, 'ru')));
}

function prettyPackage(pkg: string): string {
  const parts = pkg.split('.').filter((p) => !['com', 'tv', 'android', 'app', 'ru', 'org', 'net', 'apps', 'atv', 'androidtv', 'client', 'google'].includes(p));
  const w = parts[0] || pkg.split('.').pop() || pkg;
  return w.charAt(0).toUpperCase() + w.slice(1);
}

// ---------------------------------------------------------------------------------------- manager
type FetchFn = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>;

interface Deps {
  /** where the emulator, the image and the AVD live */
  root: string;
  fetch: FetchFn;
  /** db values */
  get: <T>(key: string) => T | undefined;
  set: (key: string, value: unknown) => void;
  /** the window in front of the PC is Android's (scrcpy) */
  isOnScreen: () => Promise<boolean>;
  /** bring Android's window to the front / TVBox back */
  showWindow: () => Promise<boolean>;
  showTvbox: () => void;
  log?: (msg: string) => void;
  /** the helper APK shipped with TVBox (resources/android/tvbox-helper.apk) */
  helperApk?: string;
}

export function defaultRoot(): string {
  if (process.platform === 'win32') return `${process.env.SystemDrive || 'C:'}\\TVBoxAndroid`;
  return path.join(os.homedir(), '.tvbox-android');
}

export class AndroidManager extends EventEmitter {
  private st: AndroidState;
  private emulator: ChildProcess | null = null;
  private mirror: ChildProcess | null = null;
  private shell: ChildProcess | null = null;
  private installing: AbortController | null = null;
  private startPromise: Promise<void> | null = null;
  private readonly sdk: string;
  private readonly home: string;
  private readonly avdHome: string;
  private helperPort = 0;
  private helperReady: Promise<boolean> | null = null;
  private mediaTimer: NodeJS.Timeout | null = null;
  private frontTimer: NodeJS.Timeout | null = null;
  private mediaJson = 'null';
  /** what an Android app plays right now (null — nothing) */
  media: AndroidMedia | null = null;
  private openedAt = 0;

  constructor(private readonly d: Deps) {
    super();
    this.sdk = path.join(d.root, 'sdk');
    this.home = path.join(d.root, 'home');
    this.avdHome = path.join(d.root, 'avd');
    const supported = process.platform === 'win32' || process.platform === 'linux';
    this.st = { phase: !supported ? 'unsupported' : this.installed ? 'installed' : 'absent', onScreen: false, image: IMAGE.label };
  }

  private log(m: string): void {
    (this.d.log || console.log)(`[android] ${m}`);
  }

  get state(): AndroidState {
    return this.st;
  }

  private publish(patch: Partial<AndroidState>): void {
    this.st = { ...this.st, ...patch };
    this.emit('state', this.st);
  }

  get installed(): boolean {
    // on Windows adb comes with scrcpy; on Linux both come from the system packages
    return !!this.d.get<{ done: boolean }>('android:install')?.done && fs.existsSync(this.emulatorExe) && (process.platform !== 'win32' || fs.existsSync(this.adbExe));
  }

  private get emulatorExe(): string {
    return path.join(this.sdk, 'emulator', process.platform === 'win32' ? 'emulator.exe' : 'emulator');
  }

  private get adbExe(): string {
    return process.platform === 'win32' ? path.join(this.d.root, 'tools', SCRCPY.dir, 'adb.exe') : 'adb';
  }

  private get scrcpyExe(): string {
    return process.platform === 'win32' ? path.join(this.d.root, 'tools', SCRCPY.dir, 'scrcpy.exe') : 'scrcpy';
  }

  /**
   * The emulator treats an SDK folder as valid only when it has `platform-tools` and `platforms`
   * (it then resolves the AVD's system image against it). We ship neither — adb comes with scrcpy —
   * so the empty folders are created: without them it fails with "Broken AVD system path".
   */
  private ensureSdkMarkers(): void {
    for (const d of ['platform-tools', 'platforms']) fs.mkdirSync(path.join(this.sdk, d), { recursive: true });
  }

  private env(): NodeJS.ProcessEnv {
    this.ensureSdkMarkers();
    return {
      ...process.env,
      ANDROID_SDK_ROOT: this.sdk,
      ANDROID_HOME: this.sdk,
      ANDROID_AVD_HOME: this.avdHome,
      ANDROID_USER_HOME: this.home,
      ANDROID_EMULATOR_HOME: this.home,
    };
  }

  // ------------------------------------------------------------------ hardware
  async hardware(): Promise<AndroidHardware> {
    let free = 0;
    try {
      const s = await fs.promises.statfs(process.platform === 'win32' ? `${process.env.SystemDrive || 'C:'}\\` : os.homedir());
      free = s.bavail * s.bsize;
    } catch {
      // unknown
    }
    let virt: AndroidHardware['virtualization'] = 'unknown';
    let canEnable = false;
    if (this.installed || fs.existsSync(this.emulatorExe)) {
      const r = await this.accelCheck();
      virt = r.ok ? 'ok' : 'off';
      canEnable = !r.ok && process.platform === 'win32';
    } else if (process.platform === 'win32') {
      virt = await windowsVirtualization();
      canEnable = virt !== 'ok';
    } else if (process.platform === 'linux') {
      virt = fs.existsSync('/dev/kvm') ? 'ok' : 'off';
    }
    const hw = assessHardware(os.totalmem(), free, os.cpus().length, virt);
    hw.canEnableHypervisor = canEnable;
    // Linux without KVM: nothing TVBox can switch on — no point downloading a gigabyte
    if (process.platform === 'linux' && virt === 'off' && !hw.blocked) hw.blocked = 'На этом компьютере нет аппаратной виртуализации (KVM) — Android не запустится';
    hw.rebootNeeded = !!this.d.get<boolean>('android:rebootNeeded') && virt !== 'ok';
    return hw;
  }

  async refresh(): Promise<AndroidState> {
    if (this.st.phase === 'unsupported') return this.st;
    const hw = await this.hardware().catch(() => undefined);
    const phase = this.st.phase === 'absent' || this.st.phase === 'installed' ? (this.installed ? 'installed' : 'absent') : this.st.phase;
    this.publish({ hw, phase, onScreen: await this.d.isOnScreen().catch(() => false) });
    return this.st;
  }

  private accelCheck(): Promise<{ ok: boolean; text: string }> {
    return new Promise((resolve) => {
      execFile(this.emulatorExe, ['-accel-check'], { env: this.env(), timeout: 20000, windowsHide: true }, (err, stdout, stderr) => {
        const text = `${stdout}\n${stderr}`.trim();
        // "WHPX(10.0.22631) is installed and usable." / "KVM (version 12) is installed and usable."
        resolve({ ok: !err && /is installed and usable/i.test(text), text });
      });
    });
  }

  /** Windows' hypervisor platform (WHPX) for the emulator: asks for admin rights; a restart follows. */
  enableHypervisor(): Promise<{ ok: boolean; error?: string }> {
    if (process.platform !== 'win32') return Promise.resolve({ ok: false, error: 'not_supported' });
    const inner = 'Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart';
    const cmd = `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','${inner}'`;
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { timeout: 10 * 60_000, windowsHide: true }, (err) => {
        if (err) return resolve({ ok: false, error: 'hypervisor_declined' });
        this.d.set('android:rebootNeeded', true);
        void this.refresh();
        resolve({ ok: true });
      });
    });
  }

  // ------------------------------------------------------------------ install
  async install(force = false): Promise<{ ok: boolean; error?: string }> {
    if (this.st.phase === 'unsupported') return { ok: false, error: 'not_supported' };
    if (this.installing) return { ok: true };
    const hw = await this.hardware();
    if (hw.blocked && !force) return { ok: false, error: 'android_hardware' };
    const ctl = new AbortController();
    this.installing = ctl;
    this.publish({ phase: 'installing', step: 'Готовим установку', progress: 0, error: undefined, hw });
    try {
      fs.mkdirSync(this.sdk, { recursive: true });
      const hostOs = process.platform === 'win32' ? 'windows' : 'linux';
      const [repo, imgXml] = await Promise.all([this.fetchText(`${REPO}repository2-3.xml`, ctl.signal), this.fetchText(IMAGE_XML, ctl.signal)]);
      const emu = pickPackage(repo, 'emulator', hostOs);
      const img = pickPackage(imgXml, IMAGE_PATH, null);
      if (!emu || !img) throw new Error('android_catalog');
      const parts: { name: string; url: string; size: number; sha1?: string; into: string; skip: boolean }[] = [
        { name: 'Эмулятор Android', url: REPO + emu.url, size: emu.size, sha1: emu.sha1, into: this.sdk, skip: this.d.get<string>('android:emulator') === emu.revision && fs.existsSync(this.emulatorExe) },
        {
          name: 'Google TV (Android 14)',
          url: `${REPO}sys-img/${IMAGE.tag}/${img.url}`,
          size: img.size,
          sha1: img.sha1,
          into: path.join(this.sdk, 'system-images', `android-${IMAGE.api}`, IMAGE.tag),
          skip: this.d.get<string>('android:image') === img.revision && fs.existsSync(path.join(this.sdk, 'system-images', `android-${IMAGE.api}`, IMAGE.tag, IMAGE.abi, 'system.img')),
        },
      ];
      if (process.platform === 'win32')
        parts.push({ name: 'Экран Android (scrcpy)', url: SCRCPY.url, size: 6_000_000, into: path.join(this.d.root, 'tools'), skip: fs.existsSync(this.scrcpyExe) });
      const total = parts.filter((p) => !p.skip).reduce((s, p) => s + p.size, 0) || 1;
      let done = 0;
      const tmp = path.join(this.d.root, 'download');
      fs.mkdirSync(tmp, { recursive: true });
      for (const p of parts) {
        if (p.skip) continue;
        const file = path.join(tmp, path.basename(new URL(p.url).pathname));
        await this.download(p.url, file, p.sha1, ctl.signal, (n) => this.publish({ step: `Скачиваем: ${p.name}`, progress: Math.min(0.97, ((done + n) / total) * 0.9) }));
        done += p.size;
        this.publish({ step: `Распаковываем: ${p.name}`, progress: Math.min(0.97, (done / total) * 0.9) });
        fs.mkdirSync(p.into, { recursive: true });
        await unzip(file, p.into);
        fs.rmSync(file, { force: true });
      }
      this.d.set('android:emulator', emu.revision);
      this.d.set('android:image', img.revision);
      this.publish({ step: 'Создаём Android', progress: 0.95 });
      this.writeAvd(hw);
      fs.rmSync(tmp, { recursive: true, force: true });
      this.d.set('android:install', { done: true, at: Date.now() });
      this.log(`installed: emulator ${emu.revision}, image ${img.revision}`);
      this.publish({ phase: 'installed', step: undefined, progress: undefined, diskGb: dirSizeGb(this.d.root) });
      void this.refresh();
      return { ok: true };
    } catch (e) {
      const aborted = ctl.signal.aborted;
      const msg = aborted ? 'cancelled' : (e as Error).message || 'android_install_failed';
      this.log(`install failed: ${msg}`);
      this.publish({ phase: this.installed ? 'installed' : 'absent', step: undefined, progress: undefined, error: aborted ? undefined : msg });
      return { ok: false, error: msg };
    } finally {
      this.installing = null;
    }
  }

  cancelInstall(): void {
    this.installing?.abort();
  }

  private writeAvd(hw: AndroidHardware): void {
    fs.mkdirSync(path.join(this.avdHome, 'tvbox.avd'), { recursive: true });
    fs.mkdirSync(this.home, { recursive: true });
    this.ensureSdkMarkers();
    const res = avdResources(hw.ramGb, hw.cores);
    const sysdir = `system-images/android-${IMAGE.api}/${IMAGE.tag}/${IMAGE.abi}/`;
    fs.writeFileSync(path.join(this.avdHome, 'tvbox.avd', 'config.ini'), avdConfig({ sysdir, ramMb: res.ramMb, cores: res.cores }));
    fs.writeFileSync(path.join(this.avdHome, 'tvbox.ini'), `avd.ini.encoding=UTF-8\npath=${path.join(this.avdHome, 'tvbox.avd')}\npath.rel=avd${path.sep}tvbox.avd\ntarget=android-${IMAGE.api}\n`);
  }

  private async fetchText(url: string, signal: AbortSignal): Promise<string> {
    const r = await this.d.fetch(url, { signal });
    if (!r.ok) throw new Error(`android_download_${r.status}`);
    return r.text();
  }

  /** Download with resume (a big image over home Wi-Fi) and a checksum. */
  private async download(url: string, file: string, sha1: string | undefined, signal: AbortSignal, progress: (n: number) => void): Promise<void> {
    const part = `${file}.part`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      try {
        const r = await this.d.fetch(url, { signal, headers: have ? { Range: `bytes=${have}-` } : {} });
        if (!r.ok || !r.body) throw new Error(`android_download_${r.status}`);
        const append = have > 0 && r.status === 206;
        const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
        let n = append ? have : 0;
        const reader = r.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            n += value.length;
            if (!out.write(value)) await new Promise<void>((res) => out.once('drain', () => res()));
            progress(n);
          }
        } finally {
          await new Promise<void>((res) => out.end(res));
        }
        break;
      } catch (e) {
        if (signal.aborted) throw e;
        this.log(`download retry ${attempt + 1}: ${(e as Error).message}`);
        if (attempt === 4) throw new Error('android_download_failed');
        await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
      }
    }
    if (sha1) {
      const got = await sha1File(part);
      if (got !== sha1) {
        fs.rmSync(part, { force: true });
        throw new Error('android_download_corrupt');
      }
    }
    fs.renameSync(part, file);
  }

  async uninstall(): Promise<{ ok: boolean }> {
    await this.stop();
    this.cancelInstall();
    await new Promise((r) => setTimeout(r, 1500));
    fs.rmSync(this.d.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 800 });
    this.d.set('android:install', null);
    this.d.set('android:emulator', null);
    this.d.set('android:image', null);
    this.publish({ phase: 'absent', diskGb: undefined, onScreen: false });
    return { ok: true };
  }

  // ------------------------------------------------------------------ run
  get running(): boolean {
    return !!this.emulator && this.emulator.exitCode === null;
  }

  /** Start Android (if needed) and show it full screen; optionally open an app / Play Store search. */
  async open(opts: { pkg?: string; search?: string; details?: string } = {}): Promise<{ ok: boolean; error?: string }> {
    if (!this.installed) return { ok: false, error: 'android_not_installed' };
    try {
      await this.ensureRunning();
      // the app first, then the picture: the TV goes straight from TVBox into the app,
      // never through Google TV's own home screen
      const want = opts.pkg || (opts.search || opts.details ? 'com.android.vending' : null);
      if (opts.pkg) await this.adb(['shell', 'monkey', '-p', opts.pkg, '-c', 'android.intent.category.LEANBACK_LAUNCHER', '1']).catch(() => this.adb(['shell', 'monkey', '-p', opts.pkg!, '1']));
      else if (opts.details) await this.adb(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `market://details?id=${opts.details}`]);
      else if (opts.search) await this.adb(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `market://search?q=${encodeURIComponent(opts.search)}&c=apps`]);
      if (want) {
        for (let i = 0; i < 20 && (await this.resumed()) !== want; i++) await new Promise((r) => setTimeout(r, 250));
      }
      await this.ensureMirror();
      this.openedAt = Date.now();
      const shown = await this.d.showWindow();
      this.publish({ onScreen: shown });
      this.startFrontWatch();
      return { ok: true };
    } catch (e) {
      const msg = (e as Error).message || 'android_start_failed';
      this.log(`open failed: ${msg}`);
      this.publish({ phase: this.running ? 'running' : 'installed', error: msg });
      return { ok: false, error: msg };
    }
  }

  private ensureRunning(): Promise<void> {
    if (this.running && this.st.phase === 'running') return Promise.resolve();
    this.startPromise ??= this.boot().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async boot(): Promise<void> {
    const acc = await this.accelCheck();
    if (!acc.ok) {
      this.log(`no acceleration: ${acc.text.slice(0, 300)}`);
      throw new Error('android_no_virtualization');
    }
    this.publish({ phase: 'starting', step: 'Запускаем Android', error: undefined });
    const args = ['-avd', 'tvbox', '-port', String(PORT), '-no-window', '-no-boot-anim', '-gpu', 'auto', '-netdelay', 'none', '-netspeed', 'full'];
    this.log(`start: ${this.emulatorExe} ${args.join(' ')}`);
    const em = spawn(this.emulatorExe, args, { env: this.env(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.emulator = em;
    let tail = '';
    const keep = (b: Buffer) => {
      tail = (tail + b.toString()).slice(-4000);
    };
    em.stdout?.on('data', keep);
    em.stderr?.on('data', keep);
    em.on('exit', (code) => {
      this.log(`emulator exited (${code}) ${tail.split('\n').slice(-6).join(' | ')}`);
      if (this.emulator === em) {
        this.emulator = null;
        this.mirror?.kill();
        this.mirror = null;
        this.shell?.kill();
        this.shell = null;
        this.publish({ phase: this.installed ? 'installed' : 'absent', onScreen: false });
      }
    });
    // first start of a fresh image: a few minutes; later ones come from the quick-boot snapshot
    const deadline = Date.now() + 8 * 60_000;
    await this.adb(['start-server']).catch(() => undefined);
    for (;;) {
      if (!this.running) throw new Error(`android_crashed: ${tail.split('\n').filter(Boolean).slice(-3).join(' | ')}`);
      if (Date.now() > deadline) throw new Error('android_boot_timeout');
      const r = await this.adb(['shell', 'getprop', 'sys.boot_completed'], 5000).catch(() => '');
      if (r.trim() === '1') break;
      await new Promise((res) => setTimeout(res, 2000));
    }
    // a TV: never sleep, no screensaver over the picture
    await this.adb(['shell', 'settings', 'put', 'global', 'stay_on_while_plugged_in', '7']).catch(() => undefined);
    await this.adb(['shell', 'settings', 'put', 'secure', 'screensaver_enabled', '0']).catch(() => undefined);
    this.publish({ phase: 'running', step: undefined });
    this.log('booted');
    void this.ensureHelper();
    this.startMediaWatch();
  }

  private async ensureMirror(): Promise<void> {
    if (this.mirror && this.mirror.exitCode === null) return;
    const args = ['-s', SERIAL, '--window-title', WINDOW_TITLE, '--fullscreen', '--window-borderless', '--no-audio', '--max-fps', '60', '--video-bit-rate', '16M', '--no-mouse-hover', '--disable-screensaver'];
    const m = spawn(this.scrcpyExe, args, { env: this.env(), windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    this.mirror = m;
    let tail = '';
    m.stderr?.on('data', (b: Buffer) => (tail = (tail + b.toString()).slice(-2000)));
    m.on('exit', (code) => {
      if (this.mirror === m) this.mirror = null;
      if (code) this.log(`scrcpy exited (${code}) ${tail.split('\n').slice(-3).join(' | ')}`);
      this.publish({ onScreen: false });
    });
    // the window appears within a second or two
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      if (m.exitCode !== null) throw new Error(`android_mirror_failed: ${tail.split('\n').filter(Boolean).slice(-2).join(' | ')}`);
      if (await this.d.isOnScreen().catch(() => false)) return;
    }
  }

  /** Back to TVBox; Android keeps running in the background (apps keep playing music). */
  hide(): void {
    if (this.frontTimer) clearTimeout(this.frontTimer);
    this.frontTimer = null;
    this.d.showTvbox();
    this.publish({ onScreen: false });
  }

  async stop(): Promise<{ ok: boolean }> {
    if (this.mediaTimer) clearTimeout(this.mediaTimer);
    if (this.frontTimer) clearTimeout(this.frontTimer);
    this.mediaTimer = this.frontTimer = null;
    this.helperPort = 0;
    if (this.media) {
      this.media = null;
      this.mediaJson = 'null';
      this.emit('media', null);
    }
    this.mirror?.kill();
    this.mirror = null;
    this.shell?.kill();
    this.shell = null;
    if (this.running) {
      // a clean shutdown saves the quick-boot snapshot: the next start takes seconds
      await this.adb(['emu', 'kill'], 15000).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 4000));
      if (this.running) this.emulator?.kill();
    }
    this.emulator = null;
    this.d.showTvbox();
    this.publish({ phase: this.installed ? 'installed' : 'absent', onScreen: false, step: undefined });
    return { ok: true };
  }

  // ------------------------------------------------------------------ input
  /** One persistent `adb shell`: key presses arrive in ~20 ms instead of ~200 ms per adb call. */
  private input(cmd: string): void {
    if (!this.running) return;
    if (!this.shell || this.shell.exitCode !== null || !this.shell.stdin?.writable) {
      this.shell = spawn(this.adbExe, ['-s', SERIAL, 'shell'], { env: this.env(), windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      this.shell.on('exit', () => (this.shell = null));
    }
    this.shell.stdin?.write(`${cmd}\n`);
  }

  key(k: string): boolean {
    const code = ANDROID_KEYS[k];
    if (code === undefined) return false;
    this.input(`input keyevent ${code}`);
    return true;
  }

  nav(k: NavKey): boolean {
    const code = navToAndroid(k);
    if (code === null) return false;
    this.input(`input keyevent ${code}`);
    return true;
  }

  /** Latin text straight in; any other letters through Android's clipboard + paste. */
  async text(s: string): Promise<void> {
    if (!s) return;
    if (/^[\x20-\x7e]*$/.test(s)) {
      this.input(`input text "${adbText(s)}"`);
      return;
    }
    this.emit('paste', s);
  }

  /**
   * Apps that can be opened, with icons. Android running: asked from the helper (or adb); otherwise
   * the list remembered from last time — the apps are on TVBox's shelf even before Android starts.
   */
  async apps(): Promise<AndroidApp[]> {
    if (!this.running || this.st.phase !== 'running') return this.d.get<AndroidApp[]>('android:apps') || [];
    let list: AndroidApp[] | null = null;
    if (await this.ensureHelper()) {
      const r = (await this.helper<AndroidApp[]>('GET', '/apps').catch(() => null)) || null;
      // the helper gives each app's own name and icon
      if (Array.isArray(r)) list = r.filter((a) => !HIDDEN_APPS.has(a.pkg));
    }
    if (!list) {
      const out = await this.adb(['shell', 'cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LEANBACK_LAUNCHER'], 10000).catch(() => '');
      list = parseLauncherApps(out);
    }
    if (!list.some((a) => a.pkg === 'com.android.vending')) list.unshift({ pkg: 'com.android.vending', name: 'Google Play', tv: true });
    list.sort((a, b) => (a.pkg === 'com.android.vending' ? -1 : b.pkg === 'com.android.vending' ? 1 : a.name.localeCompare(b.name, 'ru')));
    this.d.set('android:apps', list);
    return list;
  }

  /** Is this app installed? */
  async hasApp(pkg: string): Promise<boolean> {
    const out = await this.adb(['shell', 'pm', 'path', pkg], 8000).catch(() => '');
    return /^package:/m.test(out);
  }

  /**
   * Install an app from Google Play by its package: its Play page opens on the TV and TVBox presses
   * "Install" (the one button Google wants pressed on its own screen). Resolves when it is installed.
   */
  async playInstall(pkg: string): Promise<{ ok: boolean; error?: string; already?: boolean }> {
    if (!/^[a-zA-Z][\w]*(\.[a-zA-Z_][\w]*)+$/.test(pkg)) return { ok: false, error: 'bad_package' };
    const r = await this.open({ details: pkg });
    if (!r.ok) return r;
    if (await this.hasApp(pkg)) return { ok: true, already: true };
    // the Play page needs a moment; "Install" is the button in focus on an app that is not installed
    await new Promise((res) => setTimeout(res, 3500));
    if (await this.hasApp(pkg)) return { ok: true, already: true };
    this.input(`input keyevent ${ANDROID_KEYS.enter}`);
    for (let i = 0; i < 90; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      if (await this.hasApp(pkg)) {
        this.log(`installed from Play: ${pkg}`);
        void this.apps().then((list) => this.emit('apps', list));
        return { ok: true };
      }
    }
    return { ok: false, error: 'android_install_timeout' };
  }

  // ------------------------------------------------------------------ helper inside Android
  /** Installs / updates the helper, lets it read media sessions, forwards its port. */
  private ensureHelper(): Promise<boolean> {
    if (!this.running) return Promise.resolve(false);
    if (this.helperPort) return Promise.resolve(true);
    this.helperReady ??= (async () => {
      try {
        const apk = this.d.helperApk;
        if (!apk || !fs.existsSync(apk)) {
          this.log('helper APK missing — apps without icons, no "now playing"');
          return false;
        }
        const dump = await this.adb(['shell', 'dumpsys', 'package', HELPER.pkg], 10000).catch(() => '');
        const have = Number(/versionCode=(\d+)/.exec(dump)?.[1] || 0);
        if (have !== HELPER.version) {
          let out = await this.adb(['install', '-r', '-g', apk], 60000).catch((e: Error & { stdout?: string }) => String(e.stdout || e.message));
          // signed by another build: replace it
          if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(out)) {
            await this.adb(['uninstall', HELPER.pkg]).catch(() => '');
            out = await this.adb(['install', '-g', apk], 60000).catch((e: Error) => e.message);
          }
          this.log(`helper install: ${out.trim().split('\n').pop()}`);
        }
        await this.adb(['shell', 'cmd', 'notification', 'allow_listener', HELPER.service]).catch(() => '');
        const fwd = (await this.adb(['forward', 'tcp:0', `tcp:${HELPER.port}`])).trim();
        const port = Number(fwd) || 0;
        if (!port) return false;
        // the listener starts when Android binds it: give it a few seconds
        for (let i = 0; i < 20; i++) {
          this.helperPort = port;
          const ping = await this.helper<{ v: number }>('GET', '/ping').catch(() => null);
          if (ping?.v) {
            this.log(`helper ready (v${ping.v}) on :${port}`);
            return true;
          }
          this.helperPort = 0;
          await new Promise((r) => setTimeout(r, 500));
        }
        this.log('helper did not answer');
        return false;
      } finally {
        this.helperReady = null;
      }
    })();
    return this.helperReady;
  }

  private async helper<T>(method: 'GET' | 'POST', p: string): Promise<T> {
    if (!this.helperPort) throw new Error('helper_offline');
    const r = await this.d.fetch(`http://127.0.0.1:${this.helperPort}${p}`, { method, signal: AbortSignal.timeout(4000) } as never);
    if (!r.ok) throw new Error(`helper_${r.status}`);
    return (await r.json()) as T;
  }

  /** What Android apps play: polled while Android runs, published when it changes. */
  private startMediaWatch(): void {
    if (this.mediaTimer) return;
    const tick = async () => {
      this.mediaTimer = null;
      if (!this.running) return;
      if (this.helperPort || (await this.ensureHelper())) {
        const m = await this.helper<AndroidMedia | null>('GET', '/media').catch(() => undefined);
        if (m !== undefined) {
          const media = m && m.state !== 'stopped' && (m.title || m.artist) ? m : null;
          // compare without the moving position (the remotes count it on their own)
          const key = JSON.stringify(media ? { ...media, position: Math.round(media.position / 5) } : null);
          if (key !== this.mediaJson) {
            this.mediaJson = key;
            this.media = media;
            this.emit('media', media);
          }
        }
      }
      this.mediaTimer = setTimeout(() => void tick(), this.media?.state === 'playing' ? 1500 : 3000);
    };
    this.mediaTimer = setTimeout(() => void tick(), 1000);
  }

  /** Play / pause / next / previous / seek for what an Android app plays. */
  async mediaControl(action: 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'stop' | 'seek', seconds?: number): Promise<boolean> {
    if (!this.helperPort) return false;
    const r = await this.helper<{ ok: boolean }>('POST', `/media/${action}${action === 'seek' ? `?ms=${Math.max(0, Math.round((seconds || 0) * 1000))}` : ''}`).catch(() => null);
    setTimeout(() => {
      this.mediaJson = '';
    }, 300);
    return !!r?.ok;
  }

  /** The app in front inside Android */
  private async resumed(): Promise<string | null> {
    const out = await this.adb(['shell', 'dumpsys', 'activity', 'activities'], 6000).catch(() => '');
    return parseResumed(out);
  }

  /**
   * While Android is on the TV: when the person backs out of their app to Google TV's home screen,
   * TVBox is the home — it comes back instead.
   */
  private startFrontWatch(): void {
    if (this.frontTimer) return;
    const tick = async () => {
      this.frontTimer = null;
      if (!this.running || !this.st.onScreen) return;
      const pkg = await this.resumed();
      if (pkg && LAUNCHERS.test(pkg) && Date.now() - this.openedAt > 1500) {
        this.log('home screen reached — back to TVBox');
        this.hide();
        return;
      }
      this.frontTimer = setTimeout(() => void tick(), 700);
    };
    this.frontTimer = setTimeout(() => void tick(), 1500);
  }

  private adb(args: string[], timeout = 15000): Promise<string> {
    return new Promise((resolve, reject) => {
      const full = args[0] === 'start-server' ? args : ['-s', SERIAL, ...args];
      execFile(this.adbExe, full, { env: this.env(), timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
    });
  }

  dispose(): void {
    this.installing?.abort();
    void this.stop();
  }
}

// ---------------------------------------------------------------------------------------- helpers
async function windowsVirtualization(): Promise<AndroidHardware['virtualization']> {
  const ps =
    "$p=(Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled; $h=(Get-CimInstance Win32_ComputerSystem).HypervisorPresent; Write-Output \"$p|$h\"";
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 15000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve('unknown');
      const [fw, hv] = String(stdout).trim().split('|');
      // with a hypervisor already running, the firmware flag reads False — that is fine
      resolve(/true/i.test(hv) || /true/i.test(fw) ? 'ok' : 'off');
    });
  });
}

function unzip(file: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // Windows 10+ has bsdtar as tar.exe: it unpacks zip archives (and is much faster than Expand-Archive)
    const [cmd, args] = process.platform === 'win32' ? ['tar', ['-xf', file, '-C', into]] : ['unzip', ['-q', '-o', file, '-d', into]];
    execFile(cmd, args, { timeout: 30 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err) => (err ? reject(new Error('android_unpack_failed')) : resolve()));
  });
}

function sha1File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

function dirSizeGb(dir: string): number {
  let total = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else
        try {
          total += fs.statSync(p).size;
        } catch {
          // ignore
        }
    }
  };
  walk(dir);
  return Math.round((total / 2 ** 30) * 10) / 10;
}
