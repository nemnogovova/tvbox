import { useState } from 'react';
import { Pause, Play, Search, SkipBack, SkipForward, X } from 'lucide-react';
import { control, useStore } from '../store/store';
import { useBack } from '../lib/back';
import { UnifiedSearch } from '../components/UnifiedSearch';
import { useNav, type WatchView } from '../store/nav';
import { cx } from '../components/ui';
import { CatalogPage } from './CatalogPage';
import { LibraryPage } from './LibraryPage';
import { DownloadsPage } from './DownloadsPage';
import { ChannelsPage } from './ChannelsPage';
import { TwitchPage } from './TwitchPage';
import { YoutubePage } from './YoutubePage';
import { getPref, setPref } from '../lib/config';

type LiveKind = 'tv' | 'twitch' | 'youtube';
const KIND_ON: Record<LiveKind, string> = { tv: 'bg-fg text-ink-950', twitch: 'bg-[#9146ff] text-white', youtube: 'bg-[#ff0033] text-white' };

/** "Каналы": TV channels, Twitch and your YouTube subscriptions. The last choice is remembered. */
function LiveView({ onRemote }: { onRemote: () => void }) {
  const [kind, setKind] = useState<LiveKind>(() => {
    const k = getPref<string>('live.kind', 'tv');
    return k === 'twitch' || k === 'youtube' ? k : 'tv';
  });
  const pick = (k: LiveKind) => {
    setKind(k);
    setPref('live.kind', k);
  };
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Какие каналы" className="flex flex-wrap gap-2">
        {(
          [
            ['tv', 'ТВ-каналы'],
            ['twitch', 'Twitch'],
            ['youtube', 'YouTube'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={kind === k}
            onClick={() => pick(k)}
            className={cx(
              'rounded-full px-3.5 py-1.5 text-sm font-bold transition min-[370px]:px-4',
              kind === k ? KIND_ON[k] : 'bg-ink-800 text-fg-muted hover:text-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === 'twitch' ? <TwitchPage /> : kind === 'youtube' ? <YoutubePage /> : <ChannelsPage />}
      <NowOnTvBar onRemote={onRemote} />
    </div>
  );
}

/**
 * Picking a channel does not take you away from the list: what is on the TV sits at the bottom —
 * pause, the next / previous channel, and the full remote one tap away.
 */
function NowOnTvBar({ onRemote }: { onRemote: () => void }) {
  const p = useStore((s) => s.player);
  if (p.source !== 'iptv' && p.source !== 'twitch' && p.source !== 'youtube') return null;
  const loading = p.status === 'loading';
  return (
    <div className="sticky bottom-2 z-20 mt-2 flex items-center gap-2 rounded-2xl border border-white/[0.06] bg-ink-800/95 p-2 pl-3 shadow-[0_12px_40px_-10px_rgba(0,0,0,0.8)] backdrop-blur">
      <button className="min-w-0 flex-1 text-left" onClick={onRemote}>
        <span className="block text-[10px] font-bold uppercase tracking-wider text-fg-dim">{p.status === 'error' ? 'Не показывает' : loading ? 'Включаем…' : 'Сейчас на ТВ'}</span>
        <span className="block truncate text-sm font-bold">{p.title}</span>
      </button>
      {p.source === 'iptv' && (
        <button className="icon-btn h-10 w-10 bg-ink-700" aria-label="Предыдущий канал" onClick={() => void control({ type: 'PREVIOUS' })}>
          <SkipBack size={17} />
        </button>
      )}
      <button className="icon-btn h-10 w-10 bg-ember text-ink-950" aria-label={p.status === 'playing' ? 'Пауза' : 'Играть'} onClick={() => void control({ type: 'PLAY_PAUSE' })}>
        {p.status === 'playing' ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
      </button>
      {p.source === 'iptv' && (
        <button className="icon-btn h-10 w-10 bg-ink-700" aria-label="Следующий канал" onClick={() => void control({ type: 'NEXT' })}>
          <SkipForward size={17} />
        </button>
      )}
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
        <LiveView onRemote={onWatch} />
      ) : (
        <DownloadsPage />
      )}
        </>
      )}
    </div>
  );
}
