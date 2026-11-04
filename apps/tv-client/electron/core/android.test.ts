import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ANDROID_KEYS, adbText, assessHardware, avdConfig, avdResources, navToAndroid, parseLauncherApps, pickPackage } from './android';

// trimmed copies of Google's real SDK catalogs (dl.google.com/android/repository)
const repo = fs.readFileSync(path.join(__dirname, 'fixtures', 'repository.xml'), 'utf-8');
const tv = fs.readFileSync(path.join(__dirname, 'fixtures', 'google-tv.xml'), 'utf-8');

describe('Android SDK catalog', () => {
  it('picks the stable emulator for Windows / Linux, not the canary one', () => {
    const win = pickPackage(repo, 'emulator', 'windows');
    expect(win).toMatchObject({ url: 'emulator-windows_x64-16740729.zip', revision: '37.2.13', sha1: '4d7268aa7787c640ad892844e6c9a5f159e91ad3' });
    expect(win!.size).toBeGreaterThan(100e6);
    expect(pickPackage(repo, 'emulator', 'linux')?.url).toBe('emulator-linux_x64-16740729.zip');
  });

  it('picks the Google TV Android 14 x86 image (host independent)', () => {
    const img = pickPackage(tv, 'system-images;android-34;google-tv;x86', null);
    expect(img).toMatchObject({ url: 'x86-34_r03.zip', revision: '3.0.0', sha1: '277568ce3312a7e84f49cde8252e7bdce18faedf' });
    expect(pickPackage(tv, 'system-images;android-99;google-tv;x86', null)).toBeNull();
  });
});

describe('hardware', () => {
  it('8 GB works with a warning, 16 GB is comfortable, 4 GB and a full disk are refused', () => {
    const gb = 2 ** 30;
    expect(assessHardware(7.8 * gb, 100 * gb, 8, 'ok')).toMatchObject({ weak: true, blocked: undefined, ramGb: 7.8 });
    expect(assessHardware(15.7 * gb, 100 * gb, 8, 'ok')).toMatchObject({ weak: false, blocked: undefined });
    expect(assessHardware(4 * gb, 100 * gb, 4, 'ok').blocked).toMatch(/8 ГБ/);
    expect(assessHardware(16 * gb, 5 * gb, 8, 'ok').blocked).toMatch(/свободно 5 ГБ/);
    expect(avdResources(7.8, 8)).toEqual({ ramMb: 2048, cores: 4 });
    expect(avdResources(31, 16)).toEqual({ ramMb: 4096, cores: 4 });
    expect(avdResources(7.8, 2)).toEqual({ ramMb: 2048, cores: 2 });
  });

  it('writes a 1080p Google TV device with Google Play', () => {
    const ini = avdConfig({ sysdir: 'system-images/android-34/google-tv/x86/', ramMb: 2048, cores: 2 });
    expect(ini).toContain('PlayStore.enabled=true');
    expect(ini).toContain('image.sysdir.1=system-images/android-34/google-tv/x86/');
    expect(ini).toContain('hw.lcd.width=1920');
    expect(ini).toContain('hw.dPad=yes');
    expect(ini).toContain('tag.id=google-tv');
    expect(ini).toContain('hw.ramSize=2048');
  });
});

describe('remote → Android', () => {
  it('maps the D-pad and media keys', () => {
    expect(navToAndroid('up')).toBe(19);
    expect(navToAndroid('enter')).toBe(23);
    expect(navToAndroid('back')).toBe(4);
    expect(navToAndroid('playpause')).toBe(85);
    expect(ANDROID_KEYS.home).toBe(3);
  });

  it('escapes text for `input text`', () => {
    expect(adbText('lofi girl')).toBe('lofi%sgirl');
    expect(adbText("it's $5 & more")).toBe("it\\'s%s\\$5%s\\&%smore");
    expect(adbText('Привет')).toBe('');
  });

  it('lists launcher apps with friendly names, Google Play first, system screens hidden', () => {
    const out = `com.spotify.tv.android/com.spotify.tv.android.SpotifyTVActivity
com.google.android.youtube.tv/com.google.android.apps.youtube.tv.activity.ShellActivity
com.android.vending/com.google.android.finsky.tvmainactivity.TvMainActivity
com.google.android.apps.tv.launcherx/.home.HomeActivity
com.example.coolplayer/.Main
com.spotify.tv.android/com.spotify.tv.android.Other`;
    expect(parseLauncherApps(out)).toEqual([
      { pkg: 'com.android.vending', name: 'Google Play' },
      { pkg: 'com.example.coolplayer', name: 'Example' },
      { pkg: 'com.spotify.tv.android', name: 'Spotify' },
      { pkg: 'com.google.android.youtube.tv', name: 'YouTube' },
    ]);
  });
});

import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { AndroidManager } from './android';

describe.skipIf(process.platform !== 'linux')('AndroidManager install', () => {
  it('downloads (resuming a broken transfer), checks, unpacks and creates the device', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-android-'));
    // two small zips shaped like Google's
    fs.mkdirSync(path.join(work, 'src', 'emulator'), { recursive: true });
    fs.writeFileSync(path.join(work, 'src', 'emulator', 'emulator'), '#!/bin/sh\necho "KVM (version 12) is installed and usable."\n', { mode: 0o755 });
    fs.mkdirSync(path.join(work, 'src', 'x86'), { recursive: true });
    fs.writeFileSync(path.join(work, 'src', 'x86', 'system.img'), crypto.randomBytes(300_000));
    execFileSync('zip', ['-qr', path.join(work, 'emu.zip'), 'emulator'], { cwd: path.join(work, 'src') });
    execFileSync('zip', ['-qr', path.join(work, 'img.zip'), 'x86'], { cwd: path.join(work, 'src') });
    const files: Record<string, Buffer> = { 'emulator-linux_x64-1.zip': fs.readFileSync(path.join(work, 'emu.zip')), 'x86-34_r03.zip': fs.readFileSync(path.join(work, 'img.zip')) };
    const sha = (b: Buffer) => crypto.createHash('sha1').update(b).digest('hex');
    const pkg = (p: string, url: string, b: Buffer, os_?: string) =>
      `<remotePackage path="${p}"><revision><major>3</major></revision><channelRef ref="channel-0"/><archives><archive><complete><size>${b.length}</size><checksum type="sha1">${sha(b)}</checksum><url>${url}</url></complete>${os_ ? `<host-os>${os_}</host-os><host-arch>x64</host-arch>` : ''}</archive></archives></remotePackage>`;
    const xml: Record<string, string> = {
      'repository2-3.xml': pkg('emulator', 'emulator-linux_x64-1.zip', files['emulator-linux_x64-1.zip'], 'linux'),
      'sys-img2-3.xml': pkg('system-images;android-34;google-tv;x86', 'x86-34_r03.zip', files['x86-34_r03.zip']),
    };
    let broke = false;
    const fetchFn = async (url: string, init?: { headers?: Record<string, string> }) => {
      const name = url.split('/').pop()!;
      if (xml[name]) return new Response(xml[name]);
      const body = files[name];
      if (!body) return new Response('', { status: 404 });
      const range = /bytes=(\d+)-/.exec(init?.headers?.Range || '');
      if (range) return new Response(body.subarray(Number(range[1])), { status: 206 });
      if (name.startsWith('x86') && !broke) {
        // the first try of the big image breaks half way
        broke = true;
        const half = body.subarray(0, body.length >> 1);
        const stream = new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(half));
            c.error(new Error('connection reset'));
          },
        });
        return new Response(stream);
      }
      return new Response(body);
    };
    const db = new Map<string, unknown>();
    const root = path.join(work, 'root');
    const m = new AndroidManager({
      root,
      fetch: fetchFn as never,
      get: <T>(k: string) => db.get(k) as T,
      set: (k, v) => db.set(k, v),
      isOnScreen: async () => false,
      showWindow: async () => false,
      showTvbox: () => undefined,
      log: () => undefined,
    });
    const steps: string[] = [];
    m.on('state', (s) => s.step && steps.push(s.step));
    const r = await m.install(true);
    expect(r).toEqual({ ok: true });
    expect(broke).toBe(true);
    expect(m.state.phase).toBe('installed');
    expect(fs.existsSync(path.join(root, 'sdk', 'emulator', 'emulator'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'sdk', 'system-images', 'android-34', 'google-tv', 'x86', 'system.img'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'avd', 'tvbox.avd', 'config.ini'), 'utf-8')).toContain('PlayStore.enabled=true');
    // the emulator calls an SDK folder broken without these two
    expect(fs.existsSync(path.join(root, 'sdk', 'platform-tools'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'sdk', 'platforms'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'avd', 'tvbox.ini'), 'utf-8')).toContain('target=android-34');
    expect(fs.existsSync(path.join(root, 'download'))).toBe(false);
    expect(steps.some((s) => s.startsWith('Скачиваем: Google TV'))).toBe(true);
    expect(m.installed).toBe(true);
    // installed again: nothing is downloaded twice
    const fetched: string[] = [];
    const m2 = new AndroidManager({ root, fetch: (async (u: string, i?: never) => (fetched.push(u), fetchFn(u, i))) as never, get: <T>(k: string) => db.get(k) as T, set: (k, v) => db.set(k, v), isOnScreen: async () => false, showWindow: async () => false, showTvbox: () => undefined, log: () => undefined });
    expect((await m2.install(true)).ok).toBe(true);
    expect(fetched.filter((u) => u.endsWith('.zip'))).toEqual([]);
    await m.uninstall();
    expect(fs.existsSync(root)).toBe(false);
    expect(m.state.phase).toBe('absent');
  }, 30_000);
});

import { parseResumed, LAUNCHERS } from './android';
describe('what is in front inside Android', () => {
  it('reads the resumed activity and recognises Google TV home', () => {
    const out = `  ResumedActivity: ActivityRecord{1a2b3c u0 com.spotify.tv.android/.SpotifyTVActivity t12}
    mResumedActivity: ActivityRecord{1a2b3c u0 com.spotify.tv.android/.SpotifyTVActivity t12}`;
    expect(parseResumed(out)).toBe('com.spotify.tv.android');
    expect(parseResumed('topResumedActivity=ActivityRecord{9f u0 com.google.android.apps.tv.launcherx/.home.HomeActivity t3}')).toBe('com.google.android.apps.tv.launcherx');
    expect(parseResumed('nothing here')).toBeNull();
    expect(LAUNCHERS.test('com.google.android.apps.tv.launcherx')).toBe(true);
    expect(LAUNCHERS.test('com.spotify.tv.android')).toBe(false);
  });
});
