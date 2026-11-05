import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { ChevronLeft, Copy, ExternalLink, ListPlus, LogOut, MessageSquare, Play, Search, ThumbsDown, ThumbsUp, Youtube } from 'lucide-react';
import type { YtChannel, YtComment, YtPlaylist, YtStatus, YtVideo } from '@tvbox/shared';
import { control, errorText, toast, useStore } from '../store/store';
import { Empty, Section, Sheet, Spinner, cx } from '../components/ui';
import { getToken } from '../lib/config';
import { isNative, openExternal } from '../lib/native';

/**
 * Your YouTube on the phone — subscriptions, playlists, liked, comments, like / dislike — through
 * the official YouTube Data API. Pick on the phone, watch on the TV (YouTube TV plays it there).
 * The recommendations feed, history and "Watch later" are not in the official API.
 */
type Tab = 'feed' | 'playlists' | 'channels' | 'popular';
interface View {
  kind: 'playlist' | 'channel' | 'search';
  id: string;
  title: string;
}

const usePage = create<{ tab: Tab; view: View | null; q: string }>(() => ({ tab: 'feed', view: null, q: '' }));

async function api<T>(serverUrl: string, path: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const res = await fetch(`${serverUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${getToken() || ''}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    const j = (await res.json().catch(() => null)) as { ok: boolean; data?: T; error?: string } | null;
    if (!j) return { ok: false, error: `http_${res.status}` };
    if (!j.ok && j.error === 'not_found' && path.startsWith('/api/youtube/status')) return { ok: false, error: 'server_outdated' };
    return j;
  } catch {
    return { ok: false, error: 'offline' };
  }
}

export const YT_ERRORS: Record<string, string> = {
  youtube_quota: 'Дневной лимит YouTube API исчерпан — завтра снова заработает (поиск тратит его быстрее всего)',
  youtube_reconnect: 'YouTube попросил подключить аккаунт заново',
  youtube_not_connected: 'Подключите свой YouTube',
  youtube_comments_disabled: 'Автор отключил комментарии',
  youtube_forbidden: 'YouTube не дал доступ к этому',
  youtube_bad_keys: 'Ключи не подходят — проверьте Client ID и Client Secret',
};
const ytError = (e?: string) => (e ? YT_ERRORS[e] || errorText(e) : '');

function useYt<T>(path: string | null): { data: T | null; error: string | null; reload: () => void } {
  const serverUrl = useStore((s) => s.serverUrl);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setData(null);
    setError(null);
    void api<T>(serverUrl, path).then((r) => {
      if (!alive) return;
      if (r.ok) setData((r.data ?? null) as T);
      else setError(r.error || 'error');
    });
    return () => {
      alive = false;
    };
  }, [path, serverUrl, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

export function playOnTv(v: Pick<YtVideo, 'id' | 'title'>): Promise<boolean> {
  return control({ type: 'PLAY_SOURCE', request: { source: 'youtube', url: `https://www.youtube.com/watch?v=${v.id}`, title: v.title } });
}

export function YoutubePage() {
  const serverUrl = useStore((s) => s.serverUrl);
  const [status, setStatus] = useState<YtStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const loadStatus = useCallback(async () => {
    const r = await api<YtStatus>(serverUrl, '/api/youtube/status');
    if (r.ok && r.data) setStatus(r.data);
    else setStatusError(r.error || 'error');
  }, [serverUrl]);
  useEffect(() => {
    void loadStatus();
    // back from Google's page in the browser (Android app): check again
    const on = () => document.visibilityState === 'visible' && void loadStatus();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [loadStatus]);

  if (statusError === 'server_outdated') return <Empty icon={<Youtube size={28} />} title="Сервер устарел" text="Обновите сервер TVBox (deploy.ps1) — тогда здесь появится ваш YouTube." />;
  if (!status) return <div className="flex justify-center py-16 text-fg-muted">{statusError ? ytError(statusError) : <Spinner size={22} />}</div>;
  if (!status.configured)
    return status.canSetKeys ? (
      <YoutubeSetup status={status} onSaved={() => void loadStatus()} />
    ) : (
      <Empty icon={<Youtube size={28} />} title="YouTube ещё не подключён к серверу" text="Администратор сервера TVBox подключает его один раз — тогда здесь появятся ваши подписки и плейлисты." />
    );
  if (!status.connected) return <ConnectCard serverUrl={serverUrl} />;
  return <Library status={status} onDisconnect={() => void loadStatus()} />;
}

function ConnectCard({ serverUrl }: { serverUrl: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="panel flex flex-col items-center gap-4 p-6 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#ff0033]/15 text-[#ff0033]">
        <Youtube size={28} />
      </span>
      <div>
        <div className="text-lg font-extrabold">Ваш YouTube на телефоне</div>
        <p className="mt-1 text-sm leading-relaxed text-fg-muted">Подписки, плейлисты, понравившиеся, комментарии и лайки — выбирайте здесь, смотрите на телевизоре.</p>
      </div>
      <button
        className="btn-primary w-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await api<{ url: string }>(serverUrl, '/api/youtube/connect');
          setBusy(false);
          if (!r.ok || !r.data) return toast(ytError(r.error), 'error');
          if (isNative()) void openExternal(r.data.url);
          else window.location.href = r.data.url;
        }}
      >
        {busy ? <Spinner size={16} /> : 'Подключить YouTube'}
      </button>
      <p className="text-[11px] leading-relaxed text-fg-dim">Google спросит разрешение. Если увидите «Приложение не проверено» — это ваш собственный сервер: «Дополнительно» → «Перейти».</p>
    </div>
  );
}

function Library({ status, onDisconnect }: { status: YtStatus; onDisconnect: () => void }) {
  const serverUrl = useStore((s) => s.serverUrl);
  const { tab, view, q } = usePage();
  const [open, setOpen] = useState<YtVideo | null>(null);
  const setTab = (t: Tab) => usePage.setState({ tab: t, view: null });
  const region = (navigator.language.split('-')[1] || 'RU').toUpperCase();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        {status.channel?.avatar ? <img src={status.channel.avatar} alt="" className="h-9 w-9 rounded-full" /> : <Youtube size={22} className="text-[#ff0033]" />}
        <div className="min-w-0 flex-1 truncate text-sm font-bold">{status.channel?.title || 'Ваш YouTube'}</div>
        <button
          className="icon-btn h-9 w-9"
          aria-label="Отключить YouTube"
          onClick={async () => {
            if (!window.confirm('Отключить ваш YouTube от TVBox?')) return;
            await api(serverUrl, '/api/youtube/disconnect', { method: 'POST', body: '{}' });
            onDisconnect();
          }}
        >
          <LogOut size={16} />
        </button>
      </div>
      <form
        className="relative"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) usePage.setState({ view: { kind: 'search', id: q.trim(), title: `«${q.trim()}»` } });
        }}
      >
        <Search size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-dim" />
        <input className="field h-11 pl-10" value={q} onChange={(e) => usePage.setState({ q: e.target.value })} placeholder="Поиск на YouTube" enterKeyHint="search" />
      </form>
      {view ? (
        <>
          <button className="btn-ghost -ml-3 self-start px-3 py-1.5 text-sm" onClick={() => usePage.setState({ view: null })}>
            <ChevronLeft size={17} /> {view.title}
          </button>
          {view.kind === 'channel' ? <ChannelView id={view.id} onOpen={setOpen} /> : <VideoList path={view.kind === 'search' ? `/api/youtube/search?q=${encodeURIComponent(view.id)}` : `/api/youtube/playlist?id=${encodeURIComponent(view.id)}`} pick={(d: unknown) => (view.kind === 'search' ? (d as YtVideo[]) : (d as { videos: YtVideo[] }).videos)} onOpen={setOpen} />}
        </>
      ) : (
        <>
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4">
            {(
              [
                ['feed', 'Подписки'],
                ['playlists', 'Плейлисты'],
                ['channels', 'Каналы'],
                ['popular', 'Популярное'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)} className={cx('shrink-0 rounded-full px-4 py-1.5 text-sm font-bold transition', tab === k ? 'bg-fg text-ink-950' : 'bg-ink-800 text-fg-muted')}>
                {label}
              </button>
            ))}
          </div>
          {tab === 'feed' && <VideoList path="/api/youtube/feed" pick={(d) => d as YtVideo[]} onOpen={setOpen} empty="Новых видео в подписках нет" />}
          {tab === 'popular' && <VideoList path={`/api/youtube/popular?region=${region}`} pick={(d) => d as YtVideo[]} onOpen={setOpen} />}
          {tab === 'playlists' && <Playlists onOpen={(p) => usePage.setState({ view: { kind: 'playlist', id: p.id, title: p.title } })} />}
          {tab === 'channels' && <Channels onOpen={(c) => usePage.setState({ view: { kind: 'channel', id: c.id, title: c.title } })} />}
        </>
      )}
      <VideoSheet video={open} onClose={() => setOpen(null)} onChannel={(id, title) => {
        setOpen(null);
        usePage.setState({ view: { kind: 'channel', id, title } });
      }} />
    </div>
  );
}

function Loading({ error, onRetry }: { error: string | null; onRetry?: () => void }) {
  if (error)
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center text-sm text-fg-muted">
        {ytError(error)}
        {onRetry && (
          <button className="btn-soft" onClick={onRetry}>
            Повторить
          </button>
        )}
      </div>
    );
  // the shape of what is coming, not a spinner
  return (
    <div className="grid gap-x-3 gap-y-5 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Загрузка">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex gap-3 sm:flex-col" style={{ opacity: 1 - i * 0.12 }}>
          <div className="skeleton aspect-video w-40 shrink-0 rounded-xl sm:w-full" />
          <div className="flex-1 space-y-2 pt-1">
            <div className="skeleton h-3.5 w-11/12 rounded-full" />
            <div className="skeleton h-3.5 w-2/3 rounded-full" />
            <div className="skeleton h-2.5 w-1/3 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

function VideoList({ path, pick, onOpen, empty }: { path: string; pick: (d: unknown) => YtVideo[]; onOpen: (v: YtVideo) => void; empty?: string }) {
  const { data, error, reload } = useYt<unknown>(path);
  if (!data) return <Loading error={error} onRetry={reload} />;
  const list = pick(data);
  if (!list.length) return <p className="py-10 text-center text-sm text-fg-dim">{empty || 'Здесь пусто'}</p>;
  return (
    <div className="grid gap-x-3 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((v) => (
        <VideoCard key={v.id} v={v} onOpen={() => onOpen(v)} />
      ))}
    </div>
  );
}

export const fmtDur = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
export const fmtCount = (n?: number) => (!n ? '' : n >= 1e9 ? `${(n / 1e9).toFixed(1).replace('.', ',')} млрд` : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} млн` : n >= 1e3 ? `${Math.round(n / 1e3)} тыс.` : String(n));
export function ago(iso: string): string {
  const d = (Date.now() - Date.parse(iso)) / 1000;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))} мин. назад`;
  if (d < 86400) return `${Math.round(d / 3600)} ч. назад`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)} дн. назад`;
  if (d < 86400 * 365) return `${Math.round(d / 86400 / 30)} мес. назад`;
  return `${Math.round(d / 86400 / 365)} г. назад`;
}

function VideoCard({ v, onOpen }: { v: YtVideo; onOpen: () => void }) {
  return (
    <button className="group flex min-w-0 gap-3 text-left sm:flex-col" onClick={onOpen}>
      <span className="relative aspect-video w-40 shrink-0 overflow-hidden rounded-xl bg-ink-800 sm:w-full">
        <img src={v.thumb} alt="" loading="lazy" className="h-full w-full object-cover transition group-active:scale-[0.97]" />
        {v.live ? (
          <span className="absolute bottom-1 right-1 rounded bg-[#eb0400] px-1 text-[10px] font-extrabold text-white">В ЭФИРЕ</span>
        ) : v.duration > 0 ? (
          <span className="tabular absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[10px] font-bold text-white">{fmtDur(v.duration)}</span>
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[13px] font-bold leading-snug">{v.title}</span>
        <span className="mt-1 block truncate text-[11px] text-fg-dim">{v.channel}</span>
        <span className="block truncate text-[11px] text-fg-dim">{[v.views ? `${fmtCount(v.views)} просмотров` : '', ago(v.publishedAt)].filter(Boolean).join(' · ')}</span>
      </span>
    </button>
  );
}

function Playlists({ onOpen }: { onOpen: (p: YtPlaylist) => void }) {
  const { data, error, reload } = useYt<YtPlaylist[]>('/api/youtube/playlists');
  if (!data) return <Loading error={error} onRetry={reload} />;
  return (
    <div className="panel divide-y divide-white/[0.05] overflow-hidden">
      {data.map((p) => (
        <button key={p.id} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.03]" onClick={() => onOpen(p)}>
          {p.thumb ? <img src={p.thumb} alt="" className="h-11 w-16 rounded-lg object-cover" /> : <span className="flex h-11 w-16 items-center justify-center rounded-lg bg-ink-750 text-fg-dim">{p.id === 'liked' ? <ThumbsUp size={18} /> : <ListPlus size={18} />}</span>}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-bold">{p.title}</span>
            {p.count >= 0 && <span className="text-xs text-fg-dim">{p.count} видео</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

function Channels({ onOpen }: { onOpen: (c: YtChannel) => void }) {
  const { data, error, reload } = useYt<YtChannel[]>('/api/youtube/subscriptions');
  if (!data) return <Loading error={error} onRetry={reload} />;
  if (!data.length) return <p className="py-10 text-center text-sm text-fg-dim">Подписок нет</p>;
  return (
    <div className="grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-5">
      {data.map((c) => (
        <button key={c.id} className="flex flex-col items-center gap-1.5 text-center" onClick={() => onOpen(c)}>
          {c.avatar ? <img src={c.avatar} alt="" loading="lazy" className="h-16 w-16 rounded-full bg-ink-800 object-cover" /> : <span className="h-16 w-16 rounded-full bg-ink-800" />}
          <span className="line-clamp-2 text-[12px] font-semibold leading-tight">{c.title}</span>
        </button>
      ))}
    </div>
  );
}

function ChannelView({ id, onOpen }: { id: string; onOpen: (v: YtVideo) => void }) {
  const { data, error, reload } = useYt<{ channel: YtChannel; videos: YtVideo[] }>(`/api/youtube/channel?id=${id}`);
  if (!data) return <Loading error={error} onRetry={reload} />;
  return (
    <>
      <div className="flex items-center gap-3">
        {data.channel.avatar && <img src={data.channel.avatar} alt="" className="h-14 w-14 rounded-full" />}
        <div>
          <div className="text-lg font-extrabold">{data.channel.title}</div>
          {data.channel.subscribers ? <div className="text-xs text-fg-dim">{fmtCount(data.channel.subscribers)} подписчиков</div> : null}
        </div>
      </div>
      <div className="grid gap-x-3 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {data.videos.map((v) => (
          <VideoCard key={v.id} v={v} onOpen={() => onOpen(v)} />
        ))}
      </div>
    </>
  );
}

function VideoSheet({ video, onClose, onChannel }: { video: YtVideo | null; onClose: () => void; onChannel: (id: string, title: string) => void }) {
  const serverUrl = useStore((s) => s.serverUrl);
  const [detail, setDetail] = useState<(YtVideo & { rating: 'like' | 'dislike' | 'none' }) | null>(null);
  const [more, setMore] = useState(false);
  const [comments, setComments] = useState<YtComment[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [commentsError, setCommentsError] = useState<string | null>(null);
  useEffect(() => {
    setDetail(null);
    setMore(false);
    setComments(null);
    setNext(undefined);
    setCommentsError(null);
    if (!video) return;
    void api<YtVideo & { rating: 'like' | 'dislike' | 'none' }>(serverUrl, `/api/youtube/video?id=${video.id}`).then((r) => r.ok && r.data && setDetail(r.data));
    void api<{ comments: YtComment[]; next?: string }>(serverUrl, `/api/youtube/comments?id=${video.id}`).then((r) => {
      if (r.ok && r.data) {
        setComments(r.data.comments);
        setNext(r.data.next);
      } else setCommentsError(r.error || 'error');
    });
  }, [video?.id, serverUrl]);
  if (!video) return <Sheet open={false} onClose={onClose} title="" children={null} />;
  const v = detail || video;
  const rate = async (r: 'like' | 'dislike') => {
    if (!detail) return;
    const want = detail.rating === r ? 'none' : r;
    setDetail({ ...detail, rating: want, likes: (detail.likes || 0) + (want === 'like' ? 1 : detail.rating === 'like' ? -1 : 0) });
    const res = await api(serverUrl, '/api/youtube/rate', { method: 'POST', body: JSON.stringify({ id: video.id, rating: want }) });
    if (!res.ok) {
      toast(ytError(res.error), 'error');
      setDetail(detail);
    }
  };
  return (
    <Sheet open={!!video} onClose={onClose} title="">
      <div className="flex flex-col gap-4">
        <img src={v.thumb} alt="" className="aspect-video w-full rounded-2xl bg-ink-800 object-cover" />
        <div>
          <div className="text-[17px] font-extrabold leading-snug">{v.title}</div>
          <button className="mt-1 text-sm font-semibold text-fg-muted" onClick={() => onChannel(v.channelId, v.channel)}>
            {v.channel}
          </button>
          <div className="text-xs text-fg-dim">{[v.views ? `${fmtCount(v.views)} просмотров` : '', ago(v.publishedAt)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            className="btn-primary"
            onClick={async () => {
              if (await playOnTv(v)) {
                toast('Включено на ТВ', 'success');
                onClose();
              }
            }}
          >
            <Play size={16} fill="currentColor" /> <span className="whitespace-nowrap min-[370px]:hidden">На ТВ</span><span className="hidden whitespace-nowrap min-[370px]:inline">На телевизоре</span>
          </button>
          <button
            className="btn-soft"
            onClick={async () => {
              if (await control({ type: 'QUEUE_ADD', request: { source: 'youtube', url: `https://www.youtube.com/watch?v=${v.id}`, title: v.title } })) toast('Добавлено в очередь', 'success');
            }}
          >
            <ListPlus size={16} /> <span className="whitespace-nowrap">В очередь</span>
          </button>
        </div>
        <div className="flex gap-2">
          <button className={cx('btn-soft flex-1', detail?.rating === 'like' && 'text-ember')} disabled={!detail} onClick={() => void rate('like')}>
            <ThumbsUp size={16} fill={detail?.rating === 'like' ? 'currentColor' : 'none'} /> {fmtCount(v.likes) || 'Нравится'}
          </button>
          <button aria-label="Не нравится" className={cx('btn-soft flex-1', detail?.rating === 'dislike' && 'text-ember')} disabled={!detail} onClick={() => void rate('dislike')}>
            <ThumbsDown size={16} fill={detail?.rating === 'dislike' ? 'currentColor' : 'none'} /> <span className="hidden whitespace-nowrap min-[370px]:inline">Не нравится</span>
          </button>
        </div>
        {detail?.description && (
          <button className="rounded-2xl bg-ink-800 p-3 text-left text-sm leading-relaxed text-fg-muted" onClick={() => setMore((m) => !m)}>
            <span className={cx('block whitespace-pre-line', !more && 'line-clamp-3')}>{detail.description}</span>
            <span className="mt-1 block text-xs font-bold text-fg">{more ? 'Свернуть' : 'Ещё'}</span>
          </button>
        )}
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-extrabold">
            <MessageSquare size={16} /> Комментарии {v.comments ? <span className="font-semibold text-fg-dim">{fmtCount(v.comments)}</span> : null}
          </div>
          {comments === null ? (
            commentsError ? <p className="text-sm text-fg-dim">{ytError(commentsError)}</p> : <Spinner size={18} />
          ) : !comments.length ? (
            <p className="text-sm text-fg-dim">Комментариев нет</p>
          ) : (
            <div className="flex flex-col gap-4">
              {comments.map((c) => (
                <div key={c.id} className="flex gap-3">
                  {c.avatar ? <img src={c.avatar} alt="" loading="lazy" className="h-8 w-8 shrink-0 rounded-full" /> : <span className="h-8 w-8 shrink-0 rounded-full bg-ink-750" />}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] text-fg-dim">
                      <b className="text-fg-muted">{c.author}</b> · {ago(c.publishedAt)}
                    </div>
                    <p className="whitespace-pre-line break-words text-sm leading-snug">{c.text}</p>
                    <div className="mt-0.5 flex gap-3 text-[11px] text-fg-dim">
                      {c.likes > 0 && (
                        <span className="flex items-center gap-1">
                          <ThumbsUp size={11} /> {fmtCount(c.likes)}
                        </span>
                      )}
                      {c.replies > 0 && <span>{c.replies} ответ.</span>}
                    </div>
                  </div>
                </div>
              ))}
              {next && (
                <button
                  className="btn-soft"
                  onClick={async () => {
                    const r = await api<{ comments: YtComment[]; next?: string }>(serverUrl, `/api/youtube/comments?id=${video.id}&page=${next}`);
                    if (r.ok && r.data) {
                      setComments((c) => [...(c || []), ...r.data!.comments]);
                      setNext(r.data.next);
                    }
                  }}
                >
                  Ещё комментарии
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** The server admin connects the server's Google Cloud project (once, ~10 minutes). */
function YoutubeSetup({ status, onSaved }: { status: YtStatus; onSaved: () => void }) {
  const serverUrl = useStore((s) => s.serverUrl);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const link = (url: string, text: string) => (
    <button className="inline-flex items-center gap-1 font-semibold text-ember" onClick={() => void openExternal(url)}>
      {text} <ExternalLink size={12} />
    </button>
  );
  return (
    <Section title="Подключить YouTube к серверу" icon={<Youtube size={18} />}>
      <p className="text-sm leading-relaxed text-fg-muted">Один раз для всего сервера: свой бесплатный проект в Google Cloud. Потом каждый в доме подключает свой YouTube одной кнопкой.</p>
      <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-fg-muted">
        <li>{link('https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'Google Cloud → YouTube Data API v3')} → выберите проект (тот же, где вход через Google, или новый) → «Включить».</li>
        <li>
          {link('https://console.cloud.google.com/auth/audience', 'Аудитория (OAuth consent screen)')}: тип «Внешний», затем «Опубликовать приложение» (статус «В производстве») — иначе Google отключает доступ каждые 7 дней. Проверка Google для своего сервера не нужна.
        </li>
        <li>
          {link('https://console.cloud.google.com/auth/clients', 'Клиенты (Credentials)')} → «Создать клиента» → «Веб-приложение». В «Разрешённые URI перенаправления» добавьте:
          <span className="mt-1 flex items-center gap-2 rounded-lg bg-ink-800 px-2 py-1.5 font-mono text-[12px] text-fg">
            <span className="min-w-0 flex-1 break-all">{status.redirectUri}</span>
            <button className="icon-btn h-7 w-7 shrink-0" aria-label="Скопировать" onClick={() => void navigator.clipboard?.writeText(status.redirectUri).then(() => toast('Скопировано', 'success'))}>
              <Copy size={14} />
            </button>
          </span>
        </li>
        <li>Скопируйте «Идентификатор клиента» и «Секрет клиента» сюда.</li>
      </ol>
      <div className="mt-4 flex flex-col gap-2">
        <input className="field font-mono text-sm" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com" autoCapitalize="off" autoCorrect="off" />
        <input className="field font-mono text-sm" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="GOCSPX-…" type="password" autoCapitalize="off" autoCorrect="off" />
        {err && <p className="text-sm text-bad">{err}</p>}
        <button
          className="btn-primary"
          disabled={busy || !clientId.trim() || !secret.trim()}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            const r = await api(serverUrl, '/api/youtube/keys', { method: 'POST', body: JSON.stringify({ clientId: clientId.trim(), clientSecret: secret.trim() }) });
            setBusy(false);
            if (r.ok) {
              toast('Готово — теперь подключите свой YouTube', 'success');
              onSaved();
            } else setErr(ytError(r.error));
          }}
        >
          {busy ? <Spinner size={16} /> : 'Сохранить'}
        </button>
        <p className="text-[11px] leading-relaxed text-fg-dim">
          Ключи хранятся только на вашем сервере. Лимит бесплатного API — 10 000 единиц в день: хватает на семью, поиск тратит больше всего. Ленту рекомендаций, историю и «Смотреть позже» YouTube через API не отдаёт.
        </p>
      </div>
    </Section>
  );
}
