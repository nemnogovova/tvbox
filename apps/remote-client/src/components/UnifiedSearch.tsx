import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Clapperboard, Download, Film, Music2, Play, Search, Tv, Youtube } from 'lucide-react';
import { Events, formatDuration, searchScore, type CatalogItem, type CatalogPage, type IptvBrowseResult, type IptvChannel, type MediaItem, type MusicBrowseResult, type MusicTrack } from '@tvbox/shared';
import { ChannelTile, playChannel } from '../pages/ChannelsPage';
import { request, useStore } from '../store/store';
import { useNav } from '../store/nav';
import { buildShows, playMedia, type Show } from '../pages/LibraryPage';
import { PosterCard } from '../pages/CatalogPage';
import { playTracks } from '../lib/music';
import { Spinner, cx } from './ui';

/**
 * One search for everything at home: the library on the TV PC, downloads, the film catalog,
 * the music servers and YouTube. Results come in that order — what you already have first.
 */
export function UnifiedSearch({ query, onWatch }: { query: string; onWatch: () => void }) {
  const q = query.trim();
  const catalog = useStore((s) => s.catalog);
  const torrents = useStore((s) => s.torrents);
  const tvOnline = useStore((s) => s.presence.tvConnected);
  const hasMusic = useStore((s) => (s.musicSources?.length ?? 0) > 0);
  const openCatalogItem = useNav((s) => s.openCatalogItem);
  const openLibraryShow = useNav((s) => s.openLibraryShow);
  const setWatch = useNav((s) => s.setWatch);

  // ---- own library: films and other files one by one, series as one entry
  const local = useMemo(() => {
    const shows = buildShows(catalog);
    const out: ({ kind: 'item'; item: MediaItem; score: number } | { kind: 'show'; show: Show; score: number })[] = [];
    for (const m of catalog) {
      if (m.kind === 'episode') continue;
      const score = Math.max(searchScore(m.title, q), m.year && q.includes(String(m.year)) ? searchScore(`${m.title} ${m.year}`, q) : 0);
      if (score) out.push({ kind: 'item', item: m, score });
    }
    for (const s of shows) {
      const score = Math.max(searchScore(s.title, q), ...s.episodes.map((e) => (e.episodeTitle ? searchScore(e.episodeTitle, q) / 2 : 0)));
      if (score) out.push({ kind: 'show', show: s, score });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 8);
  }, [catalog, q]);

  const downloads = useMemo(() => torrents.filter((t) => searchScore(t.name, q)).slice(0, 4), [torrents, q]);

  // ---- the film catalog (TMDb) and the music servers ask the TV, after a pause in typing
  const [films, setFilms] = useState<CatalogItem[] | null>(null);
  const [tracks, setTracks] = useState<MusicTrack[] | null>(null);
  const [channels, setChannels] = useState<IptvChannel[] | null>(null);
  useEffect(() => {
    setFilms(null);
    setTracks(null);
    setChannels(null);
    if (q.length < 2 || !tvOnline) return;
    let alive = true;
    const t = setTimeout(() => {
      void request<CatalogPage>(Events.CATALOG_BROWSE, { kind: 'movie', query: q, page: 1 }, 20000).then((r) => alive && setFilms(r.ok && r.data ? r.data.items.slice(0, 20) : []));
      // channels of any country: a search by name means the user knows what they want
      void request<IptvBrowseResult>(Events.IPTV_BROWSE, { query: q, country: 'all', limit: 8 }, 20000).then((r) => alive && setChannels(r.ok && r.data ? r.data.channels : []));
      if (hasMusic) void request<MusicBrowseResult>(Events.MUSIC_SEARCH, { query: q }, 20000).then((r) => alive && setTracks(r.ok && r.data ? (r.data.tracks || []).slice(0, 6) : []));
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, tvOnline, hasMusic]);

  const loading = tvOnline && (films === null || (hasMusic && tracks === null));
  const nothing = !local.length && !downloads.length && !films?.length && !tracks?.length && !channels?.length && !loading;

  return (
    <div className="flex flex-col gap-6">
      {local.length > 0 && (
        <Group icon={<Film size={15} />} title="У вас в медиатеке">
          <div className="panel divide-y divide-white/[0.05] overflow-hidden">
            {local.map((r) =>
              r.kind === 'item' ? (
                <Row
                  key={r.item.id}
                  poster={r.item.poster}
                  title={r.item.title}
                  sub={[r.item.year, r.item.kind === 'movie' ? 'фильм' : 'файл', r.item.duration ? formatDuration(r.item.duration) : ''].filter(Boolean).join(' · ')}
                  action="Смотреть"
                  onClick={() => {
                    playMedia(r.item);
                    onWatch();
                  }}
                />
              ) : (
                <Row
                  key={r.show.key}
                  poster={r.show.poster}
                  title={r.show.title}
                  sub={`сериал · ${r.show.episodes.length} ${r.show.episodes.length === 1 ? 'серия' : r.show.episodes.length < 5 ? 'серии' : 'серий'}`}
                  onClick={() => openLibraryShow(r.show.key)}
                />
              ),
            )}
          </div>
        </Group>
      )}

      {downloads.length > 0 && (
        <Group icon={<Download size={15} />} title="В загрузках">
          <div className="panel divide-y divide-white/[0.05] overflow-hidden">
            {downloads.map((t) => (
              <Row key={t.id} title={t.name} sub={t.status === 'done' ? 'скачано' : `${Math.round(t.progress * 100)}%`} onClick={() => setWatch('downloads')} />
            ))}
          </div>
        </Group>
      )}

      {films && films.length > 0 && (
        <Group icon={<Clapperboard size={15} />} title="В каталоге">
          <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1 lg:-mx-1 lg:px-1">
            {films.map((f) => (
              <PosterCard key={`${f.type}:${f.id}`} item={f} onOpen={(i) => openCatalogItem({ id: i.id, type: i.type })} className="w-[118px] sm:w-[140px]" />
            ))}
          </div>
        </Group>
      )}

      {channels && channels.length > 0 && (
        <Group icon={<Tv size={15} />} title="ТВ-каналы">
          <div className="grid grid-cols-4 gap-x-3 gap-y-3 lg:grid-cols-6">
            {channels.map((c) => (
              <ChannelTile
                key={c.id}
                c={c}
                onPlay={async () => {
                  if (await playChannel(c)) onWatch();
                }}
              />
            ))}
          </div>
        </Group>
      )}

      {tracks && tracks.length > 0 && (
        <Group icon={<Music2 size={15} />} title="Музыка">
          <div className="panel divide-y divide-white/[0.05] overflow-hidden">
            {tracks.map((t, i) => (
              <Row
                key={t.id}
                title={t.title}
                sub={[t.artist, t.album, t.duration ? formatDuration(t.duration) : ''].filter(Boolean).join(' · ')}
                action={<Play size={16} fill="currentColor" />}
                onClick={() => {
                  void playTracks(tracks, i);
                  onWatch();
                }}
              />
            ))}
          </div>
        </Group>
      )}

      {tvOnline && (
        <button
          onClick={async () => {
            const r = await request(Events.YOUTUBE_OPEN, { search: q });
            if (r.ok) onWatch();
          }}
          className="panel flex items-center gap-3.5 px-4 py-3.5 text-left transition hover:border-white/10 active:scale-[0.99]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ff3d3d]/15 text-[#ff3d3d]">
            <Youtube size={20} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-bold">Найти «{q}» на YouTube</span>
            <span className="block text-xs text-fg-dim">Результаты откроются на телевизоре</span>
          </span>
        </button>
      )}

      {loading && (
        <div className="flex items-center justify-center gap-2 py-2 text-sm text-fg-dim">
          <Spinner size={16} /> Ищем в каталоге{hasMusic ? ' и музыке' : ''}…
        </div>
      )}
      {nothing && (
        <div className="flex flex-col items-center py-10 text-center text-fg-dim">
          {tvOnline ? <Search size={26} /> : <Tv size={26} />}
          <p className="mt-3 text-sm">{tvOnline ? `Ничего не нашлось по «${q}»` : 'Телевизор не в сети — искать можно только в том, что уже загружено'}</p>
        </div>
      )}
    </div>
  );
}

function Group({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section>
      <div className="label mb-2 flex items-center gap-1.5 px-1">
        {icon} {title}
      </div>
      {children}
    </section>
  );
}

function Row({ poster, title, sub, action, onClick }: { poster?: string; title: string; sub?: string; action?: ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-white/[0.03] active:bg-white/[0.05]">
      {poster !== undefined && (
        <span className="h-14 w-10 shrink-0 overflow-hidden rounded-lg bg-ink-750">{poster && <img src={poster} alt="" loading="lazy" className="h-full w-full object-cover" />}</span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{title}</span>
        {sub && <span className="block truncate text-xs text-fg-dim">{sub}</span>}
      </span>
      {action && <span className={cx('shrink-0 text-xs font-bold', typeof action === 'string' ? 'rounded-xl bg-ember/15 px-3 py-1.5 text-ember' : 'text-fg-muted')}>{action}</span>}
    </button>
  );
}
