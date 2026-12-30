import { describe, expect, it, vi } from 'vitest';
import { isMediaFrame, REOPEN_MS, selectOutput, TvAudio } from './tv-audio';
import type { ConfigStore } from './config';
import type { SystemVolume } from './system';

const hdmi = { id: '1', label: 'SAMSUNG (NVIDIA High Definition Audio)' };
const music = { id: '2', label: 'Music (Steinberg)' };
it('matches a display without ever substituting an unrelated output', () => {
  expect(selectOutput([music, hdmi], null, 'Samsung')).toBe(hdmi);
  expect(selectOutput([music, hdmi], music, 'Samsung')).toBe(music);
  expect(selectOutput([music], hdmi, 'Samsung')).toBeNull();
  expect(selectOutput([music], null, 'Samsung')).toBeNull();
  expect(selectOutput([hdmi, { ...hdmi, id: '3' }], null, 'Samsung')).toBeNull();
  expect(selectOutput([hdmi], { ...hdmi, id: 'old' }, '')).toBe(hdmi);
});

it('keeps remote volume and mute away from the OS in independent mode', async () => {
  const value = { displayMode: 'independent' };
  const config = { value, update: (patch: object) => Object.assign(value, patch) } as unknown as ConfigStore;
  const system = { refresh: vi.fn(), setVolume: vi.fn(), setMuted: vi.fn() };
  const control = new TvAudio(config, system as unknown as SystemVolume, () => null, () => undefined);
  await control.setVolume(0.2);
  await control.setMuted(true);
  expect(await control.refresh()).toEqual({ volume: 0.2, muted: true });
  for (const fn of Object.values(system)) expect(fn).not.toHaveBeenCalled();
  value.displayMode = 'appliance';
  await control.setVolume(0.8);
  expect(system.setVolume).toHaveBeenCalledWith(0.8);
});

it('routes the embedded players and nothing else', () => {
  for (const url of ['https://player.twitch.tv/?channel=a', 'https://www.youtube-nocookie.com/embed/x', 'https://www.youtube.com/embed/x']) expect(isMediaFrame(url)).toBe(true);
  for (const url of ['about:srcdoc', 'https://player.twitch.tv.evil.com/', 'http://127.0.0.1:8765/']) expect(isMediaFrame(url)).toBe(false);
});

it('unmutes a page left muted by an embedded player that never finished loading', async () => {
  let muted = false;
  const listeners: Record<string, (...a: unknown[]) => void> = {};
  const outputs = { outputs: [hdmi], defaultLabel: '' };
  const wc = {
    on: (e: string, cb: () => void) => (listeners[e] = cb), once: () => undefined,
    isDestroyed: () => false, isLoadingMainFrame: () => false, getURL: () => 'http://127.0.0.1/',
    setAudioMuted: (m: boolean) => (muted = m), isAudioMuted: () => muted,
    executeJavaScript: async () => outputs,
  } as Record<string, unknown>;
  const frame = { url: 'http://127.0.0.1/', executeJavaScript: async () => true, framesInSubtree: [] as unknown[] };
  frame.framesInSubtree = [frame];
  wc.mainFrame = frame;
  const value = { displayMode: 'independent', independentVolume: 0.4 };
  const config = { value, update: (patch: object) => Object.assign(value, patch) } as unknown as ConfigStore;
  const control = new TvAudio(config, {} as SystemVolume, () => 'Samsung', () => wc as never);
  control.attach(wc as never);
  await control.discover();
  await vi.waitFor(() => expect(muted).toBe(false));
  listeners['did-start-navigation']({}, 'https://www.youtube-nocookie.com/embed/x', false, false);
  expect(muted).toBe(true);
  await control.discover();
  await vi.waitFor(() => expect(muted).toBe(false));
  // muted on purpose stays muted
  await control.setMuted(true);
  await control.discover();
  await new Promise((r) => setTimeout(r, 20));
  expect(muted).toBe(true);
});

describe('a chosen Windows output', () => {
  const setup = async (os: { volume: number; muted: boolean }, saved: object) => {
    const routes: { level: number; blocked: boolean }[] = [];
    const device = {
      found: false, state: { volume: 0.5, muted: false }, target: '',
      setTarget(l: string) { if (l !== this.target) { this.target = l; this.found = false; } },
      async refresh() { this.found = this.target === hdmi.label; if (this.found) this.state = { ...os }; return this.state; },
      async setVolume(v: number) { if (this.found) Object.assign(os, { volume: v, muted: false }); return (this.state = { ...os }); },
      async setMuted(m: boolean) { os.muted = m; return (this.state = { ...os }); },
      async settled() { return this.state; },
      where: 'target', async route() { return this.where; },
    };
    const frame = { url: 'http://127.0.0.1/', framesInSubtree: [] as unknown[], executeJavaScript: async (js: string) => {
      routes.push(JSON.parse(js.slice(js.lastIndexOf('({"') + 1, -1)));
      return true;
    } };
    frame.framesInSubtree = [frame];
    const wc = { on: () => undefined, once: () => undefined, isDestroyed: () => false, isLoadingMainFrame: () => false, getURL: () => 'http://127.0.0.1/',
      setAudioMuted: () => undefined, isAudioMuted: () => false, mainFrame: frame, executeJavaScript: async () => ({ outputs: [hdmi, music], defaultLabel: music.label }) };
    const value: Record<string, unknown> = { displayMode: 'independent', ...saved };
    const config = { value, update: (patch: object) => Object.assign(value, patch) } as unknown as ConfigStore;
    const control = new TvAudio(config, {} as SystemVolume, () => 'Samsung', () => wc as never, device as never, () => 42);
    control.attach(wc as never);
    await control.discover();
    await control.refresh();
    return { control, os, value, routes, device, last: () => routes[routes.length - 1] };
  };

  it('is turned up itself: 100 on the remote is 100 in Windows', async () => {
    const t = await setup({ volume: 0.15, muted: false }, { independentVolume: 1 });
    expect(t.control.state.volume).toBe(0.15); // the honest value, not "100 of 15"
    await t.control.setVolume(1);
    expect(t.os).toEqual({ volume: 1, muted: false });
    expect(t.last()).toMatchObject({ level: 1, blocked: false });
    await t.control.setMuted(true);
    expect(t.os.muted).toBe(true);
    t.os.volume = 0.3; // changed in Windows
    expect((await t.control.refresh()).volume).toBe(0.3);
  });

  it('does not get louder by the update, and only once', async () => {
    const t = await setup({ volume: 1, muted: false }, { independentVolume: 0.2 });
    expect(t.os.volume).toBe(0.2);
    t.os.volume = 0.9;
    await t.control.refresh();
    expect(t.os.volume).toBe(0.9);
  });

  it('falls back to the level of the players when Windows does not know the output', async () => {
    const t = await setup({ volume: 0.7, muted: false }, { independentVolume: 0.4, audioOutput: music });
    await t.control.setVolume(0.25);
    expect(t.os.volume).toBe(0.7);
    expect(t.control.state.volume).toBe(0.25);
    expect(t.last().level).toBe(0.25);
  });

  it('goes silent and opens the output again when Windows plays elsewhere', async () => {
    const t = await setup({ volume: 1, muted: false }, { independentVolume: 1 });
    vi.useFakeTimers();
    try {
      const tick = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
      t.device.where = 'idle';
      void t.control.verify(); await tick(500);
      expect(t.last().blocked).toBe(false);
      t.device.where = 'other';
      void t.control.verify(); await tick(500);
      expect(t.last().blocked).toBe(true);
      expect(t.control.settings().audioStatus).toBe('ready');
      await tick(5100); // Chromium needs more than 5 s of silence
      expect(t.last().blocked).toBe(true);
      await tick(REOPEN_MS - 5100);
      expect(t.last().blocked).toBe(false);
      await tick(1200); // still elsewhere: silent again, for longer, and the remote says so
      expect(t.last().blocked).toBe(true);
      expect(t.control.settings().audioStatus).toBe('failed');
      await tick(REOPEN_MS + 100);
      expect(t.last().blocked).toBe(true);
      t.device.where = 'target';
      await tick(REOPEN_MS + 1000);
      expect(t.last().blocked).toBe(false);
      expect(t.control.settings().audioStatus).toBe('ready');
      expect(t.os.volume).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('does not take a stream that is just closing for a wrong output', async () => {
    const t = await setup({ volume: 1, muted: false }, { independentVolume: 1 });
    const answers = ['other', 'target'];
    t.device.route = async () => answers.shift() || 'target';
    await t.control.verify();
    expect(t.last().blocked).toBe(false);
  });
});
