import { afterEach, expect, it, vi } from 'vitest';
import { AppLauncher, type AppTarget } from './apps';
import type { RawWindow } from './desktop';
import type { TvDatabase } from './db';

const EXE = 'G:\\games\\pack\\game.exe';
const win = (hwnd: string, pid: number, exe: string): RawWindow => ({ hwnd, pid, exe, title: hwnd, cls: '', fg: false, min: false });

function setup(sound: AppTarget['sound'], open: RawWindow[] = []) {
  const windows = { list: open };
  const kv: Record<string, unknown> = { 'apps:custom': [{ id: 'g', name: 'Game', kind: 'custom', target: EXE, dir: 'G:\\games\\pack' }] };
  const db = { getJson: (k: string) => kv[k], setJson: (k: string, v: unknown) => (kv[k] = v) } as unknown as TvDatabase;
  let pid = 1000;
  const helper = {
    available: true, isReady: true, failure: null, warm: vi.fn(), dispose: vi.fn(),
    windows: async () => windows.list, focus: vi.fn(async () => true), close: vi.fn(async () => true),
    borderless: vi.fn(async (_h: string) => 'already'), place: vi.fn(async (_h: string) => 'moved'), launch: vi.fn(async () => ++pid),
  };
  const apps = new AppLauncher(helper as never, db, () => '1', vi.fn(), { collect: async () => ({}) }, () => true,
    { screen: () => ({ x: -960, y: 540 }), sound });
  // pids here are made up: nothing real may be stopped
  const killed: number[] = [];
  (apps as unknown as { stop: (pid: number) => Promise<void> }).stop = async (p) => void killed.push(p);
  (apps as unknown as { icon: () => Promise<undefined> }).icon = async () => undefined;
  return { apps, helper, windows, killed };
}
const all: AppLauncher[] = [];
afterEach(() => all.splice(0).forEach((a) => a.dispose()));

it("brings a program to TVBox's screen before stretching it, and leaves the PC's windows alone", async () => {
  const brave = win('50', 7, 'C:\\brave\\brave.exe');
  const { apps, helper, windows } = setup(async () => 'target', [brave]);
  all.push(apps);
  await apps.launch('g');
  // the PC's user opens another browser window while the game starts
  windows.list = [brave, win('51', 7, 'C:\\brave\\brave.exe'), win('60', 1001, EXE)];
  await vi.waitFor(() => expect(helper.borderless).toHaveBeenCalledWith('60'), 4000);
  expect(helper.place.mock.calls.every((c) => c[0] === '60')).toBe(true);
  expect(helper.place.mock.invocationCallOrder[0]).toBeLessThan(helper.borderless.mock.invocationCallOrder[0]);
  expect(helper.borderless.mock.calls.every((c) => c[0] === '60')).toBe(true);
  // what the game itself starts is the game's, wherever it lives
  windows.list = [...windows.list, { ...win('61', 1002, 'C:\\engine\\player.exe'), up: [1001, 4] }];
  await vi.waitFor(() => expect(helper.place.mock.calls.some((c) => c[0] === '61')).toBe(true), 2000);
  // later the same user starts something new: not the game's either
  windows.list = [...windows.list, win('70', 8, 'C:\\tg\\telegram.exe')];
  await new Promise((r) => setTimeout(r, 900));
  expect(helper.place.mock.calls.some((c) => c[0] === '70')).toBe(false);
});

it('starts a program once more when its sound stays in the wrong output', async () => {
  let asked = 0;
  const { apps, helper, killed } = setup(async () => (++asked < 7 ? 'other' : 'target'));
  all.push(apps);
  await apps.launch('g');
  await vi.waitFor(() => expect(helper.launch).toHaveBeenCalledTimes(2), 4000);
  await new Promise((r) => setTimeout(r, 600));
  expect(helper.launch).toHaveBeenCalledTimes(2);
  expect(killed).toEqual([1001]);
});

it('does not restart a program that moves over, and never touches one already open on the PC', async () => {
  let asked = 0;
  const a = setup(async () => (++asked < 3 ? 'other' : 'target'));
  all.push(a.apps);
  await a.apps.launch('g');
  await new Promise((r) => setTimeout(r, 1200));
  expect(a.helper.launch).toHaveBeenCalledTimes(1);
  const sound = vi.fn(async () => 'other' as const);
  const b = setup(sound, [win('5', 9, EXE)]);
  all.push(b.apps);
  await b.apps.launch('g');
  await new Promise((r) => setTimeout(r, 600));
  expect(sound).not.toHaveBeenCalled();
});
