import { create } from 'zustand';
import { getPref, setPref } from '../lib/config';

/**
 * Where the user is in the remote. Five places, the same on a phone and a computer:
 *   Пульт   — what plays now and how to control it (the main screen),
 *   Смотреть — find something to watch: catalog, own library, downloads,
 *   Музыка, Игры,
 *   Ещё     — casting, guest jukebox and all settings grouped by topic.
 */
export type Tab = 'remote' | 'watch' | 'music' | 'apps' | 'more';
export type WatchView = 'catalog' | 'library' | 'channels' | 'downloads';
export type MorePage = 'cast' | 'party' | 'tv' | 'youtube' | 'media' | 'idle' | 'home' | 'account' | 'device' | 'server' | 'system' | 'android';

interface NavState {
  tab: Tab;
  watch: WatchView;
  /** Open page under "Ещё" (null — the list itself) */
  more: MorePage | null;
  go: (tab: Tab, sub?: WatchView | MorePage | null) => void;
  setWatch: (v: WatchView) => void;
  openMore: (p: MorePage | null) => void;
  /** Something picked in the common search, to open on its own page */
  pendingCatalog: { id: number; type: 'movie' | 'tv' } | null;
  pendingShow: string | null;
  openCatalogItem: (o: { id: number; type: 'movie' | 'tv' }) => void;
  openLibraryShow: (showKey: string) => void;
  consume: () => void;
}

const TABS: Tab[] = ['remote', 'watch', 'music', 'apps', 'more'];
const WATCH: WatchView[] = ['catalog', 'library', 'channels', 'downloads'];

/** Tabs of TVBox ≤ 3.2 saved on the device map onto the new places. */
export function migrateTab(saved: string | null | undefined): { tab: Tab; watch?: WatchView; more?: MorePage | null } {
  switch (saved) {
    case 'catalog':
    case 'library':
    case 'downloads':
      return { tab: 'watch', watch: saved };
    case 'cast':
      return { tab: 'more', more: 'cast' };
    case 'settings':
      return { tab: 'more', more: null };
    default:
      return { tab: TABS.includes(saved as Tab) ? (saved as Tab) : 'remote' };
  }
}

const start = migrateTab(getPref<string>('tab', 'remote'));
const savedWatch = getPref<string>('watch', start.watch || 'catalog');

export const useNav = create<NavState>((set) => ({
  tab: start.tab,
  watch: start.watch || (WATCH.includes(savedWatch as WatchView) ? (savedWatch as WatchView) : 'catalog'),
  // a settings page is not where the app should reopen: start from the list
  more: start.more ?? null,
  go: (tab, sub) => {
    setPref('tab', tab);
    const patch: Partial<NavState> = { tab };
    if (tab === 'watch' && sub && WATCH.includes(sub as WatchView)) {
      patch.watch = sub as WatchView;
      setPref('watch', sub);
    }
    if (tab === 'more') patch.more = (sub as MorePage | null | undefined) ?? null;
    set(patch);
    document.querySelector('main')?.scrollTo({ top: 0 });
  },
  setWatch: (watch) => {
    setPref('watch', watch);
    set({ watch });
    document.querySelector('main')?.scrollTo({ top: 0 });
  },
  openMore: (more) => {
    set({ more });
    document.querySelector('main')?.scrollTo({ top: 0 });
  },
  pendingCatalog: null,
  pendingShow: null,
  openCatalogItem: (o) => {
    setPref('watch', 'catalog');
    set({ tab: 'watch', watch: 'catalog', pendingCatalog: o });
  },
  openLibraryShow: (key) => {
    setPref('watch', 'library');
    set({ tab: 'watch', watch: 'library', pendingShow: key });
  },
  consume: () => set({ pendingCatalog: null, pendingShow: null }),
}));
