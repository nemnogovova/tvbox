import type { WebContents, WebFrameMain } from 'electron';
import type { TvSettings } from '@tvbox/shared';
import type { ConfigStore } from './config';
import type { AudioRoute, SystemVolume } from './system';

/** Embedded players whose sound TVBox routes too (the screensaver's YouTube, Twitch). */
export const isMediaFrame = (url: string) => /^https:\/\/(player\.twitch\.tv|www\.youtube(-nocookie)?\.com)\//.test(url);

type Output = NonNullable<TvSettings['audioOutput']>;
type Devices = { outputs: Output[]; defaultLabel: string };
type Route = { output: Output | null; level: number; blocked: boolean; independent: boolean };

/** Chromium forgets a failed output 5 s after its last stream is closed. */
export const REOPEN_MS = 6500;

export function selectOutput(outputs: Output[], saved: Output | null | undefined, screenLabel: string): Output | null {
  if (saved) {
    const exact = outputs.find(o => o.id === saved.id);
    if (exact) return exact;
  }
  // Chromium IDs are origin-specific. After a port change only use an unambiguous label.
  const matches = outputs.filter(o => saved ? o.label === saved.label :
    !!screenLabel && o.label.split(' (')[0].trim().toLowerCase() === screenLabel.trim().toLowerCase());
  return matches.length === 1 ? matches[0] : null;
}

// Executed inside each media document. No Node APIs, credentials or microphone requests.
async function devices(): Promise<Devices> {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput');
  return {
    outputs: all.filter(d => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label)
      .map(d => ({ id: d.deviceId, label: d.label })),
    defaultLabel: all.find(d => d.deviceId === 'default')?.label || '',
  };
}

async function applyMediaRoute(next: Route): Promise<boolean> {
  const page = window as Window & { __tvboxRoute?: (next: Route) => Promise<boolean> };
  if (!page.__tvboxRoute) {
    let route: Route;
    let sink: string | null = '';
    let generation = 0;
    let chosenId: string | undefined;
    const originals = new WeakMap<HTMLMediaElement, number>();
    const queue = new WeakMap<HTMLMediaElement, Promise<boolean>>();
    // sound may also come from an element that never enters the page (new Audio())
    const loose = new Set<WeakRef<HTMLMediaElement>>();
    const elements = () => {
      const all = new Set<HTMLMediaElement>(Array.from(document.querySelectorAll<HTMLMediaElement>('video,audio')));
      for (const ref of loose) {
        const el = ref.deref();
        if (el) all.add(el);
        else loose.delete(ref);
      }
      return Array.from(all);
    };
    const level = (el: HTMLMediaElement) => {
      if (!route.independent) return;
      const value = !route.blocked && sink && el.sinkId === sink ? route.level : 0;
      if (Math.abs(el.volume - value) > 0.0001) el.volume = value;
    };
    const bind = (el: HTMLMediaElement): Promise<boolean> => {
      if (!route.independent && !originals.has(el)) return Promise.resolve(true);
      if (!originals.has(el)) originals.set(el, el.volume);
      level(el);
      const run = async () => {
        const rev = generation;
        try {
          if (sink !== null && el.sinkId !== sink) {
            el.volume = 0;
            await el.setSinkId(sink);
          }
          if (rev !== generation) return true;
          if (!route.independent && originals.has(el)) {
            el.volume = originals.get(el) ?? 1;
            originals.delete(el);
          } else level(el);
          return true;
        } catch {
          el.volume = 0;
          return false;
        }
      };
      const pending = (queue.get(el) || Promise.resolve(true)).then(run);
      queue.set(el, pending);
      return pending;
    };
    const onMedia = (e: Event) => {
      if (!(e.target instanceof HTMLMediaElement)) return;
      if (e.type === 'volumechange') level(e.target);
      else void bind(e.target);
    };
    const play = HTMLMediaElement.prototype.play;
    const seen = new WeakSet<HTMLMediaElement>();
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (!this.isConnected && !seen.has(this)) {
        seen.add(this);
        loose.add(new WeakRef(this));
        this.addEventListener('volumechange', () => level(this));
      }
      if (route) void bind(this);
      return play.call(this);
    };
    for (const event of ['play','loadstart','loadedmetadata','volumechange']) document.addEventListener(event, onMedia, true);
    new MutationObserver(records => {
      if (!route.independent) return;
      for (const record of records) for (const node of Array.from(record.addedNodes)) {
        if (node instanceof HTMLMediaElement) void bind(node);
        else if (node instanceof Element) node.querySelectorAll<HTMLMediaElement>('audio,video').forEach(el => void bind(el));
      }
    }).observe(document, { childList: true, subtree: true });
    page.__tvboxRoute = async update => {
      const rev = ++generation;
      route = update;
      if (!route.independent) sink = '';
      else if (!route.output || route.blocked) sink = null;
      else if (!sink || chosenId !== route.output.id) {
        chosenId = route.output.id;
        sink = null;
        elements().forEach(level);
        const all = await navigator.mediaDevices.enumerateDevices();
        if (rev !== generation) return true;
        const physical = all.filter(d => d.kind === 'audiooutput' && d.deviceId && !['default','communications'].includes(d.deviceId));
        const named = physical.filter(d => d.label === update.output!.label);
        sink = physical.find(d => d.deviceId === update.output!.id)?.deviceId || (named.length === 1 ? named[0].deviceId : null);
      }
      const ok = await Promise.all(elements().map(bind));
      return (!route.independent || route.blocked || !!sink) && ok.every(Boolean);
    };
  }
  return page.__tvboxRoute(next);
}

export class TvAudio {
  private views = new Set<WebContents>();
  private available: Devices = { outputs: [], defaultLabel: '' };
  private generation = 0;
  private failed = false;
  private lastOutput: string | undefined;
  private managed = false;
  private settled = true;
  /** the players were last told to play at full level (the output itself is turned down) */
  private fullLevel = false;
  private refreshing?: Promise<void>;
  private checking = false;
  /** all players are silent so that Chromium lets go of the output and opens it again */
  private reopening = false;
  private reopenTimer?: ReturnType<typeof setTimeout>;
  private misses = 0;
  constructor(private config: ConfigStore, private system: SystemVolume, private screen: () => string | null,
    private main: () => WebContents | undefined, /** Windows: volume of the chosen output itself */ private device?: SystemVolume,
    /** Windows: the process that plays TVBox's sound */ private soundPid?: () => number | undefined) {}

  get independent() { return this.config.value.displayMode === 'independent'; }
  get state() {
    if (this.steersDevice) return this.device!.state;
    return this.independent ? { volume: this.config.value.independentVolume ?? 0.5, muted: !!this.config.value.independentMuted } : this.system.state;
  }
  /** The slider is the output's own Windows volume; the players then stay at full level. */
  private get steersDevice() { return this.independent && !!this.device?.found && !!this.output; }
  private get output() {
    return selectOutput(this.available.outputs, this.config.value.audioOutput, this.screen() || '');
  }
  private get blocked() { return this.independent && (this.reopening || !this.output || this.screen() === null || (!this.steersDevice && this.state.muted)); }
  private get stuck() {
    return this.settled && !this.blocked && Array.from(this.views).some(wc => !wc.isDestroyed() && !wc.isLoadingMainFrame() && wc.isAudioMuted());
  }
  settings(): Partial<TvSettings> {
    return { audioOutputs: this.available.outputs, audioDefault: this.available.defaultLabel, audioCurrent: this.output?.label,
      audioStatus: this.screen() === null ? 'no_screen' : !this.output ? 'no_output' : this.failed || this.misses > 1 ? 'failed' : 'ready' };
  }
  async refresh() {
    if (!this.independent) await this.system.refresh();
    else if (this.aim()) {
      await this.device!.refresh();
      if (this.steersDevice) await this.adopt();
      if (this.steersDevice !== this.fullLevel) this.apply();
    }
    return this.state;
  }
  private aim() {
    const output = this.output;
    if (!this.device || !output) return false;
    this.device.setTarget(output.label);
    return true;
  }
  /** Keep the last real volume for the fallback; take over the old in-app level once, never louder. */
  private async adopt() {
    const c = this.config.value;
    if (!c.independentDevice) {
      const level = c.independentVolume ?? 0.5;
      const muted = !!c.independentMuted;
      this.config.update({ independentDevice: true });
      if (level < this.device!.state.volume) await this.device!.setVolume(level);
      if (muted) {
        await this.device!.settled();
        await this.device!.setMuted(true);
      }
    }
    const { volume, muted } = this.device!.state;
    if (c.independentVolume !== volume || c.independentMuted !== muted) this.config.update({ independentVolume: volume, independentMuted: muted });
  }
  async setVolume(volume: number) {
    if (!this.independent) return this.system.setVolume(volume);
    if (Number.isFinite(volume)) this.config.update({ independentVolume: Math.min(1, Math.max(0, volume)), independentMuted: false });
    if (Number.isFinite(volume) && this.aim()) {
      this.config.update({ independentDevice: true });
      await this.device!.setVolume(volume);
      if (this.steersDevice && this.fullLevel) return this.state;
    }
    this.apply();
    return this.state;
  }
  async setMuted(muted: boolean) {
    if (!this.independent) return this.system.setMuted(muted);
    this.config.update({ independentMuted: muted });
    if (this.aim()) {
      await this.device!.setMuted(muted);
      if (this.steersDevice && this.fullLevel) return this.state;
    }
    this.apply();
    return this.state;
  }
  /**
   * When Chromium fails to open the chosen output once (a TV still waking up), it silently plays into
   * the Windows default output while sinkId keeps naming the chosen one. It tries the chosen output
   * again only after every stream to it has been closed for 5 s, which never happens during a video.
   * So ask Windows where the sound goes; if elsewhere, go silent long enough and open it again.
   */
  async verify(): Promise<void> {
    const pid = this.soundPid?.();
    if (this.checking || !pid || !this.steersDevice || this.blocked || !this.settled) return;
    this.checking = true;
    const rev = this.generation;
    try {
      let route = await this.device!.route(pid);
      if (route === 'other') { // twice in a row: the old stream may only be closing
        await new Promise((r) => setTimeout(r, 400));
        route = await this.device!.route(pid);
      }
      if (rev !== this.generation || !this.steersDevice || this.blocked) return;
      if (route === 'target') this.misses = 0;
      if (route === 'other') this.reopen();
    } finally {
      this.checking = false;
    }
  }
  /** A program started from TVBox sounds where TVBox does; null: it has no output of its own to offer. */
  async program(exe: string, release = false): Promise<AudioRoute | null> {
    if (!this.independent || !this.output || !this.aim()) return null;
    return this.device!.appRoute(exe, release);
  }
  private reopen() {
    this.misses++;
    const wait = Math.min(60_000, REOPEN_MS * 2 ** (this.misses - 1));
    console.warn(`[audio] Windows plays TVBox elsewhere, not into ${this.output?.label}: reopening in ${wait} ms (${this.misses})`);
    this.reopening = true;
    this.apply();
    clearTimeout(this.reopenTimer);
    this.reopenTimer = setTimeout(() => {
      this.reopening = false;
      this.apply();
      this.verifySoon();
    }, wait);
    this.reopenTimer.unref?.();
  }
  private verifySoon() {
    const t = setTimeout(() => void this.verify(), 700);
    t.unref?.();
  }
  attach(wc: WebContents) {
    this.views.add(wc);
    wc.on('audio-state-changed', (e) => { if (e.audible) this.verifySoon(); });
    if (this.independent) wc.setAudioMuted(true);
    wc.once('destroyed', () => this.views.delete(wc));
    wc.on('did-start-navigation', (_e, url, inplace, main) => {
      if (!inplace && this.independent && (main || isMediaFrame(url))) wc.setAudioMuted(true);
    });
    wc.on('dom-ready', () => {
      if (this.independent) this.apply();
      if (wc === this.main()) void this.discover();
    });
    wc.on('did-frame-finish-load', (_e, main, pid, rid) => {
      if (main || !this.independent) return;
      const frame = wc.mainFrame.framesInSubtree.find(f => f.processId === pid && f.routingId === rid);
      if (frame && isMediaFrame(frame.url)) this.apply();
    });
  }
  discover(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const wc = this.main();
    if (!wc || wc.isDestroyed() || !wc.getURL()) return Promise.resolve();
    this.refreshing = (async () => {
      try {
        const data = await Promise.race([
          wc.executeJavaScript('(' + devices.toString() + ')()') as Promise<Devices>,
          new Promise<null>(resolve => setTimeout(() => resolve(null), 2000)),
        ]);
        if (!data || !Array.isArray(data.outputs)) return;
        const changed = JSON.stringify(this.available) !== JSON.stringify(data);
        this.available = data;
        // an embedded player closed while loading leaves its page muted: nobody else would unmute it
        if (this.independent && (changed || this.failed || this.stuck)) this.apply();
      } catch { /* The window may be navigating. */ }
    })().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }
  apply() {
    if (!this.independent && !this.managed) return;
    this.managed = this.independent;
    const rev = ++this.generation;
    const output = this.independent ? this.output : null;
    if (this.independent) this.aim();
    this.fullLevel = this.steersDevice;
    const route: Route = { independent: this.independent, output, level: this.fullLevel ? 1 : this.state.volume,
      blocked: this.blocked };
    this.settled = false;
    this.failed = false;
    const changing = output?.id !== this.lastOutput;
    if (changing) this.misses = 0;
    this.lastOutput = output?.id;
    for (const wc of this.views) {
      if (wc.isDestroyed()) continue;
      if (changing || route.blocked || !this.independent) wc.setAudioMuted(true);
      const frames = wc.mainFrame.framesInSubtree.filter(f => f === wc.mainFrame || isMediaFrame(f.url));
      const install = async (frame: WebFrameMain) => {
        try {
          return await frame.executeJavaScript('(' + applyMediaRoute.toString() + ')(' + JSON.stringify(route) + ')') === true;
        } catch { return false; }
      };
      void Promise.all(frames.map(install)).then(results => {
        if (rev === this.generation) this.settled = true;
        if (wc.isDestroyed() || rev !== this.generation) return;
        const ok = results.length > 0 && results.every(Boolean);
        if (!ok && this.independent) this.failed = true;
        wc.setAudioMuted(route.blocked || (this.independent && !ok));
      });
    }
  }
}
