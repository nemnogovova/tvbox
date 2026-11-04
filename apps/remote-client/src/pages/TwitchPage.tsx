import { useCallback, useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { ChevronLeft, ExternalLink, Search, Twitch, Users } from 'lucide-react';
import { Events, extractTwitch, type TwitchChannelInfo, type TwitchRecent } from '@tvbox/shared';
import { control, errorText, request, toast, useStore } from '../store/store';
import { Empty, Section, Spinner, cx } from '../components/ui';
import { getToken } from '../lib/config';
import { openExternal } from '../lib/native';

/**
 * Twitch on the TV: live channels and past broadcasts in Twitch's own player. A channel name or a
 * link works always; search, popular streams and "who is live" come through the server's
 * official Twitch API keys (the server admin connects them once, right here).
 */
interface Status {
  configured: boolean;
  fromEnv: boolean;
  canSetKeys: boolean;
}

async function api<T>(serverUrl: string, path: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const res = await fetch(`${serverUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${getToken() || ''}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
    });
    const j = (await res.json().catch(() => null)) as { ok: boolean; data?: T; error?: string } | null;
    // a server from before Twitch: its API answers "not_found" for /api/twitch/*
    if (!j) return { ok: false, error: `http_${res.status}` };
    if (!j.ok && j.error === 'not_found') return { ok: false, error: 'server_outdated' };
    return j;
  } catch {
    return { ok: false, error: 'offline' };
  }
}

interface SearchResult {
  live: TwitchChannelInfo[];
  offline: TwitchChannelInfo[];
  categories: { id: string; name: string; image: string }[];
}

/** What the page shows survives going to another tab and back (nothing to redo after picking a stream) */
const usePage = create<{ q: string; found: SearchResult | null; cat: { id: string; name: string } | null; catStreams: TwitchChannelInfo[] | null }>(() => ({ q: '', found: null, cat: null, catStreams: null }));

export function playTwitch(c: { login: string; name?: string }): Promise<boolean> {
  return control({ type: 'PLAY_SOURCE', request: { source: 'twitch', channel: c.login, title: c.name || c.login } });
}

const viewers = (n?: number) => (!n ? '' : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace('.', ',')} тыс.` : String(n));

export function TwitchPage() {
  const serverUrl = useStore((s) => s.serverUrl);
  const tvOnline = useStore((s) => s.presence.tvConnected);
  const playing = useStore((s) => (s.player.source === 'twitch' ? s.player.title : null));
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [recent, setRecent] = useState<TwitchRecent[]>([]);
  const [live, setLive] = useState<Map<string, TwitchChannelInfo>>(new Map());
  const [top, setTop] = useState<TwitchChannelInfo[] | null>(null);
  const { q, found, cat, catStreams } = usePage();
  const setQ = (v: string) => usePage.setState({ q: v });
  const setFound = (v: SearchResult | null) => usePage.setState({ found: v });
  const [searching, setSearching] = useState(false);
  const lang = (navigator.language || 'ru').slice(0, 2).toLowerCase();
  const openCategory = async (c: { id: string; name: string }) => {
    usePage.setState({ cat: c, catStreams: null });
    const r = await api<TwitchChannelInfo[]>(serverUrl, `/api/twitch/category?id=${c.id}&lang=${lang}`);
    usePage.setState({ catStreams: r.ok ? r.data || [] : [] });
  };

  const loadStatus = useCallback(async () => {
    const r = await api<Status>(serverUrl, '/api/twitch/status');
    if (r.ok && r.data) {
      setStatus(r.data);
      setStatusError(null);
    } else {
      setStatus({ configured: false, fromEnv: false, canSetKeys: false });
      setStatusError(r.error || null);
    }
  }, [serverUrl]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // channels watched on this TV (the same list on every phone)
  useEffect(() => {
    if (!tvOnline) return;
    void request<TwitchRecent[]>(Events.TWITCH_RECENT).then((r) => r.ok && setRecent(r.data || []));
  }, [tvOnline, playing]);

  // who of them is live; popular streams
  useEffect(() => {
    if (!status?.configured) return;
    const logins = recent.map((r) => r.channel);
    if (logins.length)
      void api<TwitchChannelInfo[]>(serverUrl, `/api/twitch/live?logins=${logins.join(',')}`).then((r) => r.ok && setLive(new Map((r.data || []).map((c) => [c.login, c]))));
    void api<TwitchChannelInfo[]>(serverUrl, `/api/twitch/top?lang=${lang}`).then((r) => setTop(r.ok ? r.data || [] : []));
  }, [status?.configured, recent, serverUrl, lang]);

  const recentCards = useMemo(
    () =>
      recent
        .map((r) => live.get(r.channel) || { login: r.channel, name: r.title || r.channel, live: false })
        // live channels first, the rest keep the "last watched" order
        .sort((a, b) => Number(b.live) - Number(a.live)),
    [recent, live],
  );

  // stays on this page: what is on the TV shows in the bar below
  const play = (c: { login: string; name?: string }) => void playTwitch(c);

  const submit = async () => {
    const s = q.trim();
    if (!s) return;
    const direct = extractTwitch(s);
    if (direct) {
      await control({ type: 'PLAY_SOURCE', request: { source: 'twitch', url: s } });
      return;
    }
    if (!status?.configured) {
      // no search without the API: only an exact channel name can be opened
      const bare = extractTwitch(s, true);
      if (bare?.channel) {
        play({ login: bare.channel });
        toast(`Открываем канал ${bare.channel} — если он не в эфире, ТВ так и скажет`, 'info');
        return;
      }
      toast('Без поиска можно открыть только точное имя канала латиницей или ссылку twitch.tv', 'warning');
      return;
    }
    setSearching(true);
    usePage.setState({ cat: null, catStreams: null });
    const r = await api<SearchResult>(serverUrl, `/api/twitch/search?q=${encodeURIComponent(s)}`);
    setSearching(false);
    if (r.ok && r.data && Array.isArray(r.data.live)) setFound(r.data);
    else toast(errorText(r.error || 'twitch_unavailable'), 'error');
  };

  if (!tvOnline) return <Empty icon={<Twitch size={28} />} title="Телевизор не в сети" text="Twitch показывает TVBox на телевизоре — включите его." />;

  return (
    <div className="flex flex-col gap-5">
      <form
        className="relative"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Search size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-dim" />
        <input
          className="field h-12 pl-11 pr-24"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            if (!e.target.value) setFound(null);
          }}
          placeholder={status?.configured ? 'Канал, стример или ссылка' : 'Имя канала или ссылка twitch.tv'}
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          aria-label="Канал Twitch"
        />
        <button className="btn-primary absolute right-1.5 top-1/2 h-9 -translate-y-1/2 px-3 text-sm" disabled={!q.trim() || searching}>
          {searching ? <Spinner size={14} /> : status?.configured && !extractTwitch(q) ? 'Найти' : 'Смотреть'}
        </button>
      </form>

      {cat ? (
        <TwitchSection
          title={
            <button className="-ml-1 flex items-center gap-1 normal-case tracking-normal" onClick={() => usePage.setState({ cat: null, catStreams: null })}>
              <ChevronLeft size={15} /> <span className="text-[13px] font-extrabold text-fg">{cat.name}</span> <span className="text-fg-dim">· в эфире</span>
            </button>
          }
        >
          {catStreams === null ? (
            <div className="flex justify-center py-8 text-fg-muted">
              <Spinner size={20} />
            </div>
          ) : catStreams.length ? (
            <Grid items={catStreams} playing={playing} onPlay={play} />
          ) : (
            <p className="text-sm text-fg-dim">Сейчас никто не транслирует</p>
          )}
        </TwitchSection>
      ) : (
        found && (
          <>
            {found.categories.length > 0 && (
              <TwitchSection title="Категории">
                <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
                  {found.categories.map((c) => (
                    <button key={c.id} className="w-[5.5rem] shrink-0 text-left" onClick={() => void openCategory(c)}>
                      <img src={c.image} alt="" loading="lazy" className="aspect-[3/4] w-full rounded-xl bg-ink-800 object-cover" />
                      <span className="mt-1 line-clamp-2 block text-[11px] font-semibold leading-tight">{c.name}</span>
                    </button>
                  ))}
                </div>
              </TwitchSection>
            )}
            <TwitchSection title={found.live.length ? 'Сейчас в эфире' : 'В эфире ничего не нашлось'}>
              {found.live.length > 0 && <Grid items={found.live} playing={playing} onPlay={play} />}
            </TwitchSection>
            {found.offline.length > 0 && (
              <TwitchSection title="Каналы не в эфире">
                <Grid items={found.offline} playing={playing} onPlay={play} compact />
              </TwitchSection>
            )}
          </>
        )
      )}

      {recentCards.length > 0 && (
        <TwitchSection title="Недавние на этом телевизоре">
          <Grid items={recentCards} playing={playing} onPlay={play} compact />
        </TwitchSection>
      )}

      {status?.configured && !found && !cat && (
        <TwitchSection title="Популярное сейчас">
          {top === null ? (
            <div className="flex justify-center py-8 text-fg-muted">
              <Spinner size={20} />
            </div>
          ) : top.length ? (
            <Grid items={top} playing={playing} onPlay={play} />
          ) : (
            <p className="text-sm text-fg-dim">Twitch не ответил — попробуйте позже</p>
          )}
        </TwitchSection>
      )}

      {status && !status.configured && (statusError === 'server_outdated' ? (
        <p className="rounded-2xl bg-ink-800 p-4 text-sm leading-relaxed text-fg-muted">{errorText('server_outdated')} — тогда появятся поиск и популярные трансляции. Каналы по имени работают и сейчас.</p>
      ) : status.canSetKeys ? (
        <TwitchKeysCard serverUrl={serverUrl} onSaved={() => void loadStatus()} />
      ) : (
        <p className="rounded-2xl bg-ink-800 p-4 text-sm leading-relaxed text-fg-muted">
          Каналы по имени и ссылки работают. Поиск и популярные трансляции появятся, когда администратор сервера подключит Twitch.
        </p>
      ))}
      {!recentCards.length && !found && !cat && !status?.configured && (
        <p className="text-center text-[11px] leading-relaxed text-fg-dim">Совет: в приложении Twitch нажмите «Поделиться» → TVBox — трансляция сразу откроется на телевизоре.</p>
      )}
    </div>
  );
}

function TwitchSection({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-fg-dim">{title}</h3>
      {children}
    </section>
  );
}

function Grid({ items, playing, onPlay, compact }: { items: TwitchChannelInfo[]; playing: string | null; onPlay: (c: TwitchChannelInfo) => void; compact?: boolean }) {
  return (
    <div className={cx('grid gap-x-3 gap-y-4', compact ? 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4')}>
      {items.map((c) => (
        <button key={c.login} className="group flex min-w-0 flex-col gap-1.5 text-left" onClick={() => onPlay(c)}>
          <div
            className={cx(
              'relative w-full overflow-hidden rounded-2xl bg-gradient-to-br from-[#3a2a5c] to-[#1d1830] ring-1 transition group-active:scale-[0.97]',
              compact && !c.live ? 'aspect-square' : 'aspect-video',
              playing && (playing === c.name || playing === c.login) ? 'ring-2 ring-ember' : 'ring-white/[0.05] group-hover:ring-[#9146ff]/60',
            )}
          >
            {c.image || c.avatar ? (
              <img src={c.live ? c.image : c.avatar || c.image} alt="" loading="lazy" className={cx('h-full w-full', c.live ? 'object-cover' : 'object-cover opacity-90')} />
            ) : (
              <span className="flex h-full items-center justify-center px-2 text-center text-sm font-extrabold text-fg-muted">{c.name}</span>
            )}
            {c.live && (
              <span className="absolute left-1.5 top-1.5 rounded-md bg-[#eb0400] px-1.5 text-[10px] font-extrabold uppercase leading-5 text-white">В эфире</span>
            )}
            {c.live && !!c.viewers && (
              <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-md bg-black/65 px-1.5 text-[10px] font-bold leading-5 text-white">
                <Users size={10} /> {viewers(c.viewers)}
              </span>
            )}
          </div>
          <span className="truncate text-[13px] font-bold leading-tight">{c.name}</span>
          {!compact && (c.title || c.game) && <span className="-mt-1 line-clamp-2 text-[11px] leading-snug text-fg-dim">{[c.game, c.title].filter(Boolean).join(' · ')}</span>}
        </button>
      ))}
    </div>
  );
}

/** The server admin connects the server's own Twitch application (2 minutes, free). */
function TwitchKeysCard({ serverUrl, onSaved }: { serverUrl: string; onSaved: () => void }) {
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setErr(null);
    const r = await api<unknown>(serverUrl, '/api/twitch/keys', { method: 'POST', body: JSON.stringify({ clientId: clientId.trim(), clientSecret: secret.trim() }) });
    setBusy(false);
    if (r.ok) {
      toast('Twitch подключён', 'success');
      onSaved();
    } else setErr(errorText(r.error || 'twitch_bad_keys'));
  };
  return (
    <Section title="Подключить поиск Twitch" icon={<Twitch size={18} />}>
      <p className="text-sm leading-relaxed text-fg-muted">Каналы по имени работают и так. Для поиска, популярных и «кто сейчас в эфире» серверу нужно своё бесплатное приложение Twitch — это делается один раз:</p>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-fg-muted">
        <li>
          Откройте{' '}
          <button className="inline-flex items-center gap-1 font-semibold text-ember" onClick={() => void openExternal('https://dev.twitch.tv/console/apps/create')}>
            dev.twitch.tv → Register Your Application <ExternalLink size={12} />
          </button>{' '}
          и войдите своим аккаунтом Twitch.
        </li>
        <li>
          Name — любое (например, <b>TVBox Home</b>), OAuth Redirect URL — <b className="break-all">http://localhost</b>, Category — <b>Application Integration</b>, Client Type — <b>Confidential</b>.
        </li>
        <li>Нажмите Create, затем Manage: скопируйте Client ID, нажмите New Secret и скопируйте его.</li>
      </ol>
      <div className="mt-4 flex flex-col gap-2">
        <input className="field font-mono text-sm" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Client ID" autoCapitalize="off" autoCorrect="off" />
        <input className="field font-mono text-sm" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Client Secret" type="password" autoCapitalize="off" autoCorrect="off" />
        {err && <p className="text-sm text-bad">{err}</p>}
        <button className="btn-primary" disabled={busy || !clientId.trim() || !secret.trim()} onClick={() => void save()}>
          {busy ? <Spinner size={16} /> : 'Подключить'}
        </button>
        <p className="text-[11px] leading-relaxed text-fg-dim">Ключи хранятся только на вашем сервере TVBox. Видео при этом смотрится в официальном плеере Twitch.</p>
      </div>
    </Section>
  );
}
