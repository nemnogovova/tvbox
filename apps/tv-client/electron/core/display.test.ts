import { describe, it, expect } from 'vitest';
import { clampScale, describeDisplays, pickPlacement, windowBounds, type DisplayLike } from './display';

const mk = (id: number, w: number, h: number, x = 0, label = ''): DisplayLike => ({ id, label, bounds: { x, y: 0, width: w, height: h }, size: { width: w, height: h }, scaleFactor: 1 });
const laptop = mk(1, 1920, 1080, 0, 'Встроенный');
const tv = mk(2, 3840, 2160, 1920, 'LG TV');
const small = mk(3, 1280, 1024, 5760);

describe('display placement', () => {
  it('appliance mode always takes the main screen', () => {
    expect(pickPlacement([laptop, tv], 1, 'appliance')).toEqual({ display: laptop, fullscreen: true });
    expect(pickPlacement([laptop, tv], 1, undefined, 2)).toEqual({ display: laptop, fullscreen: true });
  });

  it('screen mode goes to the TV, not the main monitor', () => {
    expect(pickPlacement([laptop, tv], 1, 'screen')).toEqual({ display: tv, fullscreen: true });
    // the biggest other screen is the TV
    expect(pickPlacement([laptop, small, tv], 1, 'screen').display.id).toBe(2);
  });

  it('respects the chosen screen', () => {
    expect(pickPlacement([laptop, small, tv], 1, 'screen', 3).display.id).toBe(3);
    // choosing the main screen in second-screen mode would take the PC over: pick another one
    expect(pickPlacement([laptop, tv], 1, 'screen', 1).display.id).toBe(2);
    // the chosen screen is unplugged: fall back to another one
    expect(pickPlacement([laptop, tv], 1, 'screen', 99).display.id).toBe(2);
  });

  it('with one screen, second-screen mode opens a window instead of taking the PC over', () => {
    expect(pickPlacement([laptop], 1, 'screen')).toEqual({ display: laptop, fullscreen: false });
    expect(pickPlacement([laptop], 1, 'screen', 1)).toEqual({ display: laptop, fullscreen: false });
  });

  it('never substitutes the work monitor or another display for a pinned independent TV', () => {
    expect(pickPlacement([laptop, tv, small], 1, 'independent', 2)).toEqual({ display: tv, fullscreen: true });
    expect(pickPlacement([laptop, small], 1, 'independent', 2).fullscreen).toBe(false);
    expect(pickPlacement([laptop, tv], 2, 'independent', 2).fullscreen).toBe(false);
    expect(pickPlacement([laptop], 1, 'independent').fullscreen).toBe(false);
  });

  it('window bounds stay inside the display', () => {
    const b = windowBounds(tv);
    expect(b.x).toBeGreaterThanOrEqual(1920);
    expect(b.x + b.width).toBeLessThanOrEqual(1920 + 3840);
    const tiny = windowBounds(mk(9, 800, 600));
    expect(tiny.width).toBeLessThanOrEqual(800);
    expect(tiny.height).toBeLessThanOrEqual(600);
  });

  it('describes screens for the remote', () => {
    expect(describeDisplays([laptop, mk(5, 1920, 1080)], 1)).toEqual([
      { id: 1, label: 'Встроенный', width: 1920, height: 1080, primary: true },
      { id: 5, label: 'Экран 2', width: 1920, height: 1080, primary: false },
    ]);
  });

  it('clamps the interface scale', () => {
    expect(clampScale(1.234)).toBe(1.23);
    expect(clampScale(9)).toBe(2);
    expect(clampScale(0.1)).toBe(0.6);
    expect(clampScale('x')).toBe(1);
    expect(clampScale(-1)).toBe(1);
  });
});
