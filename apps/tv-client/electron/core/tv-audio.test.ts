import { expect, it, vi } from 'vitest';
import { isMediaFrame, selectOutput, TvAudio } from './tv-audio';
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
