import type { PowerAction } from '@tvbox/shared';
import type { RawAppsListing, RawWindow } from '../core/desktop';
import type { SystemVolume } from '../core/system';

/**
 * Platform adapters. The TVBox core (player, library, YouTube, remote protocol…) never talks to
 * the OS directly: everything that differs between Windows, Linux and macOS lives behind these
 * interfaces. A new OS = a new adapter; the core does not change.
 */

/** Mouse, keyboard and other programs' windows. */
export interface DesktopAdapter {
  /** This OS can be controlled at all (the touchpad, launching programs) */
  readonly available: boolean;
  /** Why control does not work right now (shown on the remote) */
  readonly failure: string | null;
  /** Ready for commands (the Windows helper compiles for a moment after start) */
  readonly isReady: boolean;
  warm(): void;
  dispose(): void;

  // ---- windows (ids are decimal strings)
  windows(selfPid?: number): Promise<RawWindow[]>;
  close(id: string): Promise<boolean | null>;
  focus(id: string): Promise<boolean | null>;
  windowState(id: string, state: 'maximize' | 'minimize' | 'restore'): Promise<boolean | null>;
  /** Make the window fill the screen; 'small' — it has a fixed size */
  borderless(id: string): Promise<string | null>;
  /** Bring the window to the screen with this point (real pixels), without the focus */
  place?(id: string, at: { x: number; y: number }): Promise<string | null>;
  /** Start a program; its process id (0 — unknown) */
  launch(file: string, args?: string, dir?: string): Promise<number>;

  // ---- input
  move(dx: number, dy: number): void;
  button(b: 'left' | 'right' | 'middle', down: boolean): void;
  click(b?: 'left' | 'right' | 'middle', double?: boolean): void;
  wheel(dy: number, dx?: number): void;
  /** A key by its TVBox name (enter, escape, up, f11, a…) with modifiers (ctrl, alt, shift, win) */
  key(key: string, mods?: string[]): boolean;
  text(s: string): void;
}

/** Where installed programs and games come from. */
export interface AppSource {
  collect(desktop: DesktopAdapter): Promise<RawAppsListing>;
}

export interface Platform {
  id: NodeJS.Platform;
  /** for the log and the remote */
  name: string;
  desktop: DesktopAdapter;
  apps: AppSource;
  volume: SystemVolume;
  power(action: Exclude<PowerAction, 'restart-app'>): Promise<void>;
}
