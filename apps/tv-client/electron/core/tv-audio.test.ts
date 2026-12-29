import { expect, it, vi } from 'vitest';
import { selectOutput, TvAudio } from './tv-audio';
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
