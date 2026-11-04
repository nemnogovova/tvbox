import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { ChevronDown, ListPlus, Plus, Radio, Trash2, Tv } from 'lucide-react';
import { Events, type IptvBrowseResult, type IptvChannel, type IptvPlaylist } from '@tvbox/shared';
import { act, control, errorText, isOwner, request, toast, useStore } from '../store/store';
import { Empty, Sheet, Spinner, cx } from '../components/ui';
import { getPref, setPref } from '../lib/config';

/**
 * TV channels: free channels from the open list (iptv-org) of your region plus your own
 * playlists. Working channels come first — the TV checks every stream that is on screen.
 */
const PAGE = 60;

let regionNames: Intl.DisplayNames | null = null;
export function countryName(code: string): string {
  if (code === 'all') return 'Весь мир';
  try {
    regionNames ||= new Intl.DisplayNames(['ru'], { type: 'region' });
    return regionNames.of(code) || code;
  } catch {
    return code;
  }
}

export function playChannel(c: IptvChannel): Promise<boolean> {
  return control({ type: 'PLAY_SOURCE', request: { source: 'iptv', channelId: c.id, title: c.name } });
}

const useListPrefs = create<{ category?: string; playlist?: string }>(() => ({}));

export function ChannelsPage() {
  const tvOnline = useStore((s) => s.presence.tvConnected);
  const owner = useStore(isOwner);
  const playing = useStore((s) => (s.player.source === 'iptv' ? s.player.title : null));
  const [country, setCountry] = useState<string | undefined>(undefined);
  // the chosen category / playlist survive leaving the tab and coming back
  const category = useListPrefs((s) => s.category);
  const playlist = useListPrefs((s) => s.playlist);
  const setCategory = (c: string | undefined) => useListPrefs.setState({ category: c });
  const setPlaylist = (p: string | undefined) => useListPrefs.setState({ playlist: p });
  const [data, setData] = useState<IptvBrowseResult | null>(null);
  const [list, setList] = useState<IptvChannel[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickCountry, setPickCountry] = useState(false);
  const [managePl, setManagePl] = useState(false);
  const seq = useRef(0);

  const load = useCallback(
    async (offset: number, refresh = false) => {
      const my = ++seq.current;
      if (!refresh) setBusy(true);
      const r = await request<IptvBrowseResult>(Events.IPTV_BROWSE, { country, category, playlist, offset, limit: PAGE }, 30000);
      if (my !== seq.current) return null;
      setBusy(false);
      if (!r.ok || !r.data) {
        setError(r.error || 'error');
        return null;
      }
      const d = r.data;
      setError(null);
      setData(d);
      setList((prev) => {
        if (offset > 0) {
          const seen = new Set(prev.map((c) => c.id));
          return [...prev, ...d.channels.filter((c) => !seen.has(c.id))];
        }
        if (!refresh) return d.channels;
        // a re-check while the user looks: update the dots, keep the order (nothing jumps)
        const fresh = new Map(d.channels.map((c) => [c.id, c]));
        const kept = prev.map((c) => fresh.get(c.id) || c);
        const ids = new Set(kept.map((c) => c.id));
        const all = [...kept, ...d.channels.filter((c) => !ids.has(c.id))];
        // …except the ones that turned out dead: they go to the end
        return [...all.filter((c) => c.health !== 'bad'), ...all.filter((c) => c.health === 'bad')];
      });
      return d;
    },
    [country, category, playlist],
  );

  // first page; while the TV checks the channels on screen, ask again a few times
  useEffect(() => {
    if (!tvOnline) return;
    let alive = true;
    let tries = 0;
    const run = async (refresh: boolean) => {
      const d = await load(0, refresh);
      if (!alive || !d) return;
      if ((d.checking || d.loading) && tries++ < 4) setTimeout(() => alive && void run(true), d.loading ? 4000 : 3500);
    };
    void run(false);
    return () => {
      alive = false;
    };
  }, [tvOnline, load]);

  const cats = data?.categories || [];
  const shownCountry = data?.country || country || '';

  if (!tvOnline) return <Empty icon={<Tv size={28} />} title="Телевизор не в сети" text="Каналы показывает TVBox на телевизоре — включите его." />;
  if (error && !data) return <Empty icon={<Tv size={28} />} title="Каналы не загрузились" text={errorText(error)} action={<button className="btn-soft" onClick={() => void load(0)}>Повторить</button>} />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <button className="btn-soft px-3.5 py-2 text-sm" onClick={() => setPickCountry(true)} disabled={!!playlist}>
          {playlist ? 'Свой плейлист' : countryName(shownCountry)} <ChevronDown size={15} />
        </button>
        {(data?.playlists.length || 0) > 0 && (
          <button className={cx('btn-ghost px-3 py-2 text-sm', playlist && 'text-ember')} onClick={() => setPlaylist(playlist ? undefined : data!.playlists[0].id)}>
            <ListPlus size={15} /> {playlist ? 'Все каналы' : 'Мои плейлисты'}
          </button>
        )}
        {owner && (
          <button className="icon-btn ml-auto h-10 w-10" aria-label="Свои плейлисты" onClick={() => setManagePl(true)}>
            <Plus size={19} />
          </button>
        )}
      </div>

      {cats.length > 1 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-wrap lg:px-0">
          <Chip active={!category} onClick={() => setCategory(undefined)}>
            Все
          </Chip>
          {cats.slice(0, 18).map((c) => (
            <Chip key={c.id} active={category === c.id} onClick={() => setCategory(category === c.id ? undefined : c.id)}>
              {c.name}
            </Chip>
          ))}
        </div>
      )}

      {data?.loading && !list.length ? (
        <div className="flex flex-col items-center gap-3 py-14 text-center text-sm text-fg-muted">
          <Spinner size={22} />
          Телевизор скачивает список открытых каналов — это нужно один раз
        </div>
      ) : busy && !list.length ? (
        <div className="flex justify-center py-14 text-fg-muted">
          <Spinner size={22} />
        </div>
      ) : !list.length ? (
        <Empty icon={<Radio size={28} />} title="Здесь каналов нет" text="Выберите другую страну или категорию — или добавьте свой плейлист." />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-4 lg:grid-cols-5">
            {list.map((c) => (
              <ChannelTile
                key={c.id}
                c={c}
                playing={playing === c.name}
                // stays on the list: what is on the TV shows in the bar below
                onPlay={() => void playChannel(c)}
              />
            ))}
          </div>
          {data && list.length < data.total && (
            <button className="btn-soft mx-auto" disabled={busy} onClick={() => void load(list.length)}>
              {busy ? <Spinner size={16} /> : `Ещё каналы · ${data.total - list.length}`}
            </button>
          )}
          <p className="text-center text-[11px] leading-relaxed text-fg-dim">
            Открытые каналы — из общедоступного списка iptv-org. Зелёная точка — канал проверен и показывает.
          </p>
        </>
      )}

      <CountrySheet
        open={pickCountry}
        onClose={() => setPickCountry(false)}
        countries={data?.countries || []}
        current={shownCountry}
        onPick={(c) => {
          // the TV remembers the choice for every phone; this phone keeps a short "recent" list
          setPref('channels.recentCountries', [c, ...getPref<string[]>('channels.recentCountries', []).filter((x) => x !== c)].slice(0, 5));
          setCountry(c);
          setCategory(undefined);
          setPickCountry(false);
        }}
      />
      <PlaylistsSheet open={managePl} onClose={() => setManagePl(false)} playlists={data?.playlists || []} onChanged={() => void load(0)} />
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-sm font-semibold transition', active ? 'bg-ember text-ink-950' : 'bg-ink-800 text-fg-muted hover:text-fg')}
    >
      {children}
    </button>
  );
}

export function ChannelTile({ c, playing, onPlay }: { c: IptvChannel; playing?: boolean; onPlay: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <button onClick={onPlay} className={cx('group flex flex-col gap-1.5 text-left', c.health === 'bad' && 'opacity-45')}>
      <div
        className={cx(
          // a mid grey: dark and light logos both stay readable
          'relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-[#4a5163] to-[#2f3441] ring-1 transition group-active:scale-[0.97]',
          playing ? 'ring-2 ring-ember' : 'ring-white/[0.05] group-hover:ring-ember/50',
        )}
      >
        {c.logo && !broken ? (
          <img
            src={c.logo}
            alt=""
            loading="lazy"
            onError={() => setBroken(true)}
            // imgur answers deleted pictures with a "does not exist" image instead of an error
            // (a redirect to removed.png, 161×81 — the address of the <img> stays the original one)
            onLoad={(e) => {
              const i = e.currentTarget;
              if (/removed\.png/.test(i.currentSrc) || (/imgur\.com/i.test(c.logo || '') && i.naturalWidth === 161 && i.naturalHeight === 81)) setBroken(true);
            }}
            className="h-[70%] w-[78%] object-contain drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
          />
        ) : (
          <span className="px-2 text-center text-sm font-extrabold leading-tight text-fg-muted">{c.name}</span>
        )}
        <span
          title={c.health === 'ok' ? 'Показывает' : c.health === 'bad' ? 'Не отвечает' : 'Проверяем'}
          className={cx('absolute right-1.5 top-1.5 h-2 w-2 rounded-full', c.health === 'ok' ? 'bg-ok' : c.health === 'bad' ? 'bg-bad' : 'bg-fg-dim/50')}
        />
        {c.quality && /1080|2160/.test(c.quality) && (
          <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1 text-[9px] font-bold text-fg-muted">{c.quality.startsWith('2160') ? '4K' : 'HD'}</span>
        )}
      </div>
      <span className="line-clamp-2 px-0.5 text-[12px] font-bold leading-tight">{c.name}</span>
    </button>
  );
}

function CountrySheet({ open, onClose, countries, current, onPick }: { open: boolean; onClose: () => void; countries: { id: string; count: number }[]; current: string; onPick: (c: string) => void }) {
  const [q, setQ] = useState('');
  // a fresh search every time the sheet opens
  useEffect(() => {
    if (open) setQ('');
  }, [open]);
  const named = useMemo(() => countries.map((c) => ({ ...c, name: countryName(c.id) })), [countries]);
  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    return named.filter((c) => !s || c.name.toLowerCase().includes(s) || c.id.toLowerCase() === s).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [named, q]);
  // no typing for the usual choice: the current country, recent ones and the biggest lists first
  const quick = useMemo(() => {
    const byId = new Map(named.map((c) => [c.id, c]));
    const ids = [current, ...getPref<string[]>('channels.recentCountries', [])].filter((id, i, a) => id && id !== 'all' && byId.has(id) && a.indexOf(id) === i);
    for (const c of [...named].sort((a, b) => b.count - a.count)) {
      if (ids.length >= 8) break;
      if (!ids.includes(c.id)) ids.push(c.id);
    }
    return ids.map((id) => byId.get(id)!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [named, current, open]);
  const searching = q.trim().length > 0;
  return (
    <Sheet open={open} onClose={onClose} title="Каналы какой страны">
      <input className="field mb-3" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти страну" />
      {!searching && quick.length > 0 && (
        <>
          <div className="mb-1 px-3 text-[11px] font-bold uppercase tracking-wider text-fg-dim">Часто выбирают</div>
          <div className="mb-3 flex flex-col">
            {quick.map((c) => (
              <CountryRow key={c.id} name={c.name} count={c.count} active={current === c.id} onClick={() => onPick(c.id)} />
            ))}
            <CountryRow name="Весь мир" active={current === 'all'} onClick={() => onPick('all')} />
          </div>
          <div className="mb-1 px-3 text-[11px] font-bold uppercase tracking-wider text-fg-dim">Все страны</div>
        </>
      )}
      <div className="flex flex-col">
        {searching && <CountryRow name="Весь мир" active={current === 'all'} onClick={() => onPick('all')} />}
        {items.map((c) => (
          <CountryRow key={c.id} name={c.name} count={c.count} active={current === c.id} onClick={() => onPick(c.id)} />
        ))}
        {searching && items.length === 0 && <p className="px-3 py-4 text-sm text-fg-dim">Такой страны в списке нет</p>}
      </div>
    </Sheet>
  );
}

function CountryRow({ name, count, active, onClick }: { name: string; count?: number; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={cx('flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-white/5', active && 'text-ember')}>
      <span className="flex-1 font-semibold">{name}</span>
      {count !== undefined && <span className="text-xs text-fg-dim">{count}</span>}
    </button>
  );
}

function PlaylistsSheet({ open, onClose, playlists, onChanged }: { open: boolean; onClose: () => void; playlists: IptvPlaylist[]; onChanged: () => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={open} onClose={onClose} title="Свои плейлисты">
      <p className="mb-4 text-sm leading-relaxed text-fg-muted">
        Ссылка на M3U-плейлист вашего IPTV-провайдера. Его каналы появятся вместе с открытыми, независимо от страны.
      </p>
      {playlists.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          {playlists.map((p) => (
            <div key={p.id} className="flex items-center gap-3 rounded-2xl bg-ink-800 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold">{p.name}</div>
                <div className={cx('truncate text-xs', p.error ? 'text-bad' : 'text-fg-dim')}>{p.error ? 'не загрузился — проверьте ссылку' : `${p.channels} каналов`}</div>
              </div>
              <button
                className="icon-btn h-9 w-9"
                aria-label={`Удалить ${p.name}`}
                onClick={async () => {
                  const r = await act(Events.IPTV_PLAYLIST_REMOVE, { id: p.id }, 'Плейлист удалён');
                  if (r.ok) onChanged();
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const r = await request<IptvPlaylist>(Events.IPTV_PLAYLIST_ADD, { url: url.trim(), name: name.trim() || undefined }, 40000);
          setBusy(false);
          if (!r.ok) return toast(errorText(r.error), 'error');
          toast(`Добавлено каналов: ${r.data?.channels ?? 0}`, 'success');
          setUrl('');
          setName('');
          onChanged();
        }}
      >
        <input className="field" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/playlist.m3u" />
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Название (необязательно)" maxLength={60} />
        <button className="btn-primary" disabled={busy || !/^https?:\/\/\S+/.test(url.trim())}>
          {busy ? <Spinner size={16} /> : 'Добавить плейлист'}
        </button>
      </form>
    </Sheet>
  );
}
