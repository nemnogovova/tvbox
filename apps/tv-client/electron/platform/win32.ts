import { DesktopHelper } from '../core/desktop';
import { collectShortcuts, readSteamPath } from '../core/apps';
import { SystemVolume, powerAction } from '../core/system';
import type { AppSource, DesktopAdapter, Platform } from './types';

/** Windows: Start menu / desktop shortcuts, Microsoft Store and Steam. */
export const win32Apps: AppSource = {
  async collect(desktop) {
    const helper = desktop as DesktopHelper;
    // shortcuts and Steam are read directly; only Store apps need PowerShell (optional)
    const [shortcuts, steamPath, store] = await Promise.all([
      collectShortcuts().catch((e) => {
        console.error('[apps] shortcuts', e);
        return [];
      }),
      readSteamPath(),
      helper.available && typeof helper.storeApps === 'function' ? helper.storeApps().catch(() => null) : Promise.resolve(null),
    ]);
    return { shortcuts, steamPath, store: store || [], registry: [] };
  },
};

export function createWin32(): Platform {
  return {
    id: 'win32',
    name: 'Windows',
    desktop: new DesktopHelper() as DesktopAdapter,
    apps: win32Apps,
    volume: new SystemVolume(),
    power: powerAction,
  };
}
