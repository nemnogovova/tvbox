import { useState } from 'react';
import { Search, X } from 'lucide-react';
import { useStore } from '../store/store';
import { useBack } from '../lib/back';
import { UnifiedSearch } from '../components/UnifiedSearch';
import { useNav, type WatchView } from '../store/nav';
import { cx } from '../components/ui';
import { CatalogPage } from './CatalogPage';
import { LibraryPage } from './LibraryPage';
import { DownloadsPage } from './DownloadsPage';
import { ChannelsPage } from './ChannelsPage';
import { TwitchPage } from './TwitchPage';
import { getPref, setPref } from '../lib/config';

/** "Каналы": TV channels and Twitch — both are live streams. The last choice is remembered. */
function LiveView({ onWatch }: { onWatch: () => void }) {
  const [kind, setKind] = useState<'tv' | 'twitch'>(() => (getPref<string>('live.kind', 'tv') === 'twitch' ? 'twitch' : 'tv'));
  const pick = (k: 'tv' | 'twitch') => {
    setKind(k);
    setPref('live.kind', k);
  };
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Какие каналы" className="flex gap-2">
        {(
          [
            ['tv', 'ТВ-каналы'],
            ['twitch', 'Twitch'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={kind === k}
            onClick={() => pick(k)}
            className={cx(
              'rounded-full px-4 py-1.5 text-sm font-bold transition',
              kind === k ? (k === 'twitch' ? 'bg-[#9146ff] text-white' : 'bg-fg text-ink-950') : 'bg-ink-800 text-fg-muted hover:text-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === 'twitch' ? <TwitchPage onWatch={onWatch} /> : <ChannelsPage onWatch={onWatch} />}
    </div>
  );
}

/**
 * "Смотреть": everything to pick a film or a show from — the catalog (find and stream),
 * your own library on the TV PC and what is downloading. One place instead of three tabs.
 */
export function WatchPage({ onWatch }: { onWatch: () => void }) {
  const view = useNav((s) => s.watch);
  const setView = useNav((s) => s.setWatch);
  const go = useNav((s) => s.go);
  const downloads = useStore((s) => s.torrents.filter((t) => t.status === 'downloading' || t.status === 'metadata').length);
  const [query, setQuery] = useState('');
  const searching = query.trim().length >= 2;
  useBack(!!query, () => setQuery(''));
  // a result was picked: its page opens below, the search steps aside
  const picked = useNav((s) => !!(s.pendingCatalog || s.pendingShow));
  const [lastView, setLastView] = useState(view);
  if (picked && query) setQuery('');
  if (lastView !== view) {
    setLastView(view);
    if (query) setQuery('');
  }
  const options: { value: WatchView; label: string; badge?: number }[] = [
    { value: 'catalog', label: 'Каталог' },
    { value: 'library', label: 'Медиатека' },
    { value: 'channels', label: 'Каналы' },
    { value: 'downloads', label: 'Загрузки', badge: downloads },
  ];
  return (
    <div className="watch-embed flex flex-col gap-4">
      <div className="relative lg:max-w-xl">
        <Search size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-dim" />
        <input
          className="field h-12 pl-11 pr-11"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Фильмы, сериалы, музыка, YouTube…"
          enterKeyHint="search"
          aria-label="Поиск по всему"
        />
        {query && (
          <button className="icon-btn absolute right-1 top-1/2 h-10 w-10 -translate-y-1/2" aria-label="Очистить поиск" onClick={() => setQuery('')}>
            <X size={18} />
          </button>
        )}
      </div>
      {searching ? (
        <UnifiedSearch query={query} onWatch={onWatch} />
      ) : (
        <>
      <div role="tablist" aria-label="Что смотреть" className="grid grid-cols-4 rounded-2xl bg-ink-800 p-1 lg:max-w-lg">
        {options.map((o) => (
          <button
            key={o.value}
            role="tab"
            aria-selected={view === o.value}
            onClick={() => setView(o.value)}
            className={cx(
              // narrow phones (320–360 px): four words still fit, the badge sits on the corner, not on the word
              'relative min-w-0 rounded-xl px-0.5 py-2.5 text-[12px] font-bold tracking-tight transition min-[370px]:text-[13px] sm:text-sm',
              view === o.value ? 'bg-ink-600 text-fg shadow' : 'text-fg-dim hover:text-fg-muted',
            )}
          >
            <span className="block truncate">{o.label}</span>
            {!!o.badge && <span className="absolute -right-0.5 -top-1 min-w-[16px] rounded-full bg-ember px-1 text-[10px] leading-4 text-ink-950">{o.badge}</span>}
          </button>
        ))}
      </div>
      {view === 'catalog' ? (
        <CatalogPage onWatch={onWatch} onOpenSettings={() => go('more', 'media')} hideSearch />
      ) : view === 'library' ? (
        <LibraryPage />
      ) : view === 'channels' ? (
        <LiveView onWatch={onWatch} />
      ) : (
        <DownloadsPage />
      )}
        </>
      )}
    </div>
  );
}
