import type { DisplayInfo, DisplayMode } from '@tvbox/shared';

export interface DisplayLike {
  id: number;
  label?: string;
  bounds: { x: number; y: number; width: number; height: number };
  size: { width: number; height: number };
  scaleFactor: number;
}

export interface Placement {
  display: DisplayLike;
  /** Full screen on that display; false: an ordinary window (second-screen mode with one screen) */
  fullscreen: boolean;
}

/**
 * Where the TVBox window goes.
 *  appliance — full screen on the main display (the PC is the TV box);
 *  screen    — full screen on the chosen display, or on any display that is not the main one
 *              (the TV on HDMI next to a monitor). With a single screen TVBox does not take it
 *              over: it opens as an ordinary window, so the PC stays usable.
 */
export function pickPlacement(displays: DisplayLike[], primaryId: number, mode: DisplayMode | undefined, displayId?: number): Placement {
  const primary = displays.find((d) => d.id === primaryId) || displays[0];
  if (mode !== 'screen' && mode !== 'independent') return { display: primary, fullscreen: true };
  const chosen = displayId !== undefined ? displays.find((d) => d.id === displayId) : undefined;
  // A pinned screen disappearing must not move playback to a different monitor.
  if (mode === 'independent' && displayId !== undefined && (!chosen || chosen.id === primary.id)) {
    return { display: primary, fullscreen: false };
  }
  if (chosen && (chosen.id !== primary.id || displays.length === 1)) return { display: chosen, fullscreen: chosen.id !== primary.id };
  // the largest of the other screens is most likely the TV
  const others = displays.filter((d) => d.id !== primary.id).sort((a, b) => b.size.width * b.size.height - a.size.width * a.size.height);
  if (others[0]) return { display: others[0], fullscreen: true };
  return { display: primary, fullscreen: false };
}

/** A window in the middle of the display, 2/3 of its size (second-screen mode without a second screen). */
export function windowBounds(d: DisplayLike): { x: number; y: number; width: number; height: number } {
  const width = Math.round(Math.max(960, d.bounds.width * 0.66));
  const height = Math.round(Math.max(540, d.bounds.height * 0.66));
  return {
    x: d.bounds.x + Math.round((d.bounds.width - Math.min(width, d.bounds.width)) / 2),
    y: d.bounds.y + Math.round((d.bounds.height - Math.min(height, d.bounds.height)) / 2),
    width: Math.min(width, d.bounds.width),
    height: Math.min(height, d.bounds.height),
  };
}

export function describeDisplays(displays: DisplayLike[], primaryId: number): DisplayInfo[] {
  return displays.map((d, i) => {
    const w = Math.round(d.size.width * d.scaleFactor);
    const h = Math.round(d.size.height * d.scaleFactor);
    const name = d.label && d.label.trim() ? d.label.trim() : `Экран ${i + 1}`;
    return { id: d.id, label: name, width: w, height: h, primary: d.id === primaryId };
  });
}

/** Clamp the interface scale to something usable. */
export function clampScale(v: unknown): number {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return 1;
  return Math.round(Math.min(2, Math.max(0.6, n)) * 100) / 100;
}
