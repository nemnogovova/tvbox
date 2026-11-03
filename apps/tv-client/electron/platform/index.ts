import { SystemVolume, powerAction } from '../core/system';
import type { DesktopAdapter, Platform } from './types';
import { createWin32 } from './win32';
import { createLinux } from './linux';

export type { AppSource, DesktopAdapter, Platform } from './types';

/** An OS without an adapter yet: TVBox plays, the touchpad and programs say so honestly. */
class NoDesktop implements DesktopAdapter {
  readonly available = false;
  readonly failure = 'Управление программами на этой системе пока не поддерживается';
  readonly isReady = false;
  warm() {}
  dispose() {}
  async windows() {
    return [];
  }
  async close() {
    return null;
  }
  async focus() {
    return null;
  }
  async windowState() {
    return null;
  }
  async borderless() {
    return null;
  }
  async launch(): Promise<number> {
    throw new Error('not_supported');
  }
  move() {}
  button() {}
  click() {}
  wheel() {}
  key() {
    return false;
  }
  text() {}
}

export function createPlatform(id: NodeJS.Platform = process.platform): Platform {
  if (id === 'win32') return createWin32();
  if (id === 'linux') return createLinux();
  return { id, name: id === 'darwin' ? 'macOS' : id, desktop: new NoDesktop(), apps: { collect: async () => ({}) }, volume: new SystemVolume(), power: powerAction };
}
