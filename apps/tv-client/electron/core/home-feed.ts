import { EventEmitter } from 'node:events';
import type { TwitchChannelInfo, YtVideo } from '@tvbox/shared';
import type { HomeCard, HomeFeed, PlayTarget } from '../../src/bridge';

/**
 * The home screen shows everything this TV is used for, not only the library: what was played here
 * (YouTube, Twitch, TV channels, music, links) and what is new — the household's YouTube
 * subscriptions and the Twitch channels watched here that are live now (both via the server).
 */
const MAX_HISTORY = 60;
const REFRESH_MS = 15 * 60_000;

export const ytThumb = (id: string, big = true) => `https://i.ytimg.com/vi/${id}/${big ? 'maxresdefault' : 'hqdefault'}.jpg`;
export const twitchPreview = (login: string) => `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-1280x720.jpg`;

/** A thing that started playing → a card for "recently on this TV" (null: the library shows it already). */
export function historyCard(t: PlayTarget, at = Date.now()): HomeCard | null {
  switch (t.source) {
    case 'youtube':
      return {
        id: `youtube:${t.videoId || t.list || t.title}`,
        source: 'youtube',
        title: t.title,
        subtitle: t.subtitle,
        image: t.videoId ? ytThumb(t.videoId) : t.backdrop || t.poster,
        at,
      };
    case 'twitch':
      return {
        id: `twitch:${t.twitchChannel || t.twitchVideo || t.title}`,
        source: 'twitch',
        title: t.twitchChannel && t.title === t.twitchChannel ? t.twitchChannel : t.title,
        subtitle: t.twitchVideo ? 'Запись трансляции' : 'Twitch',
        image: t.twitchChannel ? twitchPreview(t.twitchChannel) : t.poster,
        at,
      };
    case 'iptv':
      return { id: `iptv:${t.channelId || t.title}`, source: 'iptv', title: t.title, subtitle: 'ТВ-канал', art: t.poster, at };
    case 'music': {
      const [song] = t.title.split(' · ');
      return { id: `music:${t.album || t.title}`, source: 'music', title: t.album || song, subtitle: t.album ? t.artist : t.artist || undefined, art: t.poster, at };
    }
    case 'url':
      return { id: `video:${t.url || t.title}`, source: 'video', title: t.title, subtitle: t.subtitle, image: t.backdrop || t.poster, at };
    default:
      return null;
  }
}

export function addToHistory(list: HomeCard[], card: HomeCard): HomeCard[] {
  return [card, ...list.filter((c) => c.id !== card.id)].slice(0, MAX_HISTORY);
}

const fmtViewers = (n?: number) => (!n ? '' : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace('.', ',')} тыс. зрителей` : `${n} зрителей`);

export function youtubeCards(list: YtVideo[]): HomeCard[] {
  return list.map((v) => ({
      id: `youtube:${v.id}`,
      source: 'youtube' as const,
      title: v.title,
      subtitle: v.channel,
      image: ytThumb(v.id),
      live: v.live,
      note: v.live ? 'В эфире' : Date.now() - Date.parse(v.publishedAt) < 2 * 86400_000 ? 'Новое' : undefined,
      at: Date.parse(v.publishedAt) || undefined,
    }));
}

export function twitchCards(list: TwitchChannelInfo[]): HomeCard[] {
  return list
    .filter((c) => c.live)
    .map((c) => ({
      id: `twitch:${c.login}`,
      source: 'twitch' as const,
      title: c.name || c.login,
      subtitle: [c.game, c.title].filter(Boolean).join(' — '),
      image: twitchPreview(c.login),
      art: c.avatar,
      live: true,
      note: fmtViewers(c.viewers) || 'В эфире',
    }));
}

export class HomeFeedService extends EventEmitter {
  private feed: HomeFeed;
  private lastFetch = 0;
  private fetching: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastKey = '';

  constructor(
    private readonly d: {
      get: <T>(k: string) => T | undefined;
      set: (k: string, v: unknown) => void;
      /** server address and the TV's token (null: not paired / offline) */
      server: () => { base: string; token: string } | null;
      /** Twitch channels watched on this TV, newest first */
      twitchLogins: () => string[];
      fetch?: typeof fetch;
      log?: (m: string) => void;
    },
  ) {
    super();
    this.feed = { history: d.get<HomeCard[]>('home:history') || [], youtube: [], twitch: [] };
  }

  get value(): HomeFeed {
    return this.feed;
  }

  /** Called on every player state: something new is playing → remember it. */
  played(t: PlayTarget | null, playing: boolean): void {
    if (!t || !playing || t.key === this.lastKey) return;
    this.lastKey = t.key;
    const card = historyCard(t);
    if (!card) return;
    this.feed = { ...this.feed, history: addToHistory(this.feed.history, card) };
    this.d.set('home:history', this.feed.history);
    this.emit('change', this.feed);
  }

  start(): void {
    this.timer ??= setInterval(() => void this.refresh(true), REFRESH_MS);
    void this.refresh(true);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** @param force ask the server even if the last answer is fresh */
  refresh(force = false): Promise<void> {
    if (!force && Date.now() - this.lastFetch < 5 * 60_000) return Promise.resolve();
    this.fetching ??= this.load().finally(() => {
      this.fetching = null;
    });
    return this.fetching;
  }

  private async load(): Promise<void> {
    const srv = this.d.server();
    if (!srv?.token) return;
    try {
      const logins = this.d.twitchLogins().slice(0, 20).join(',');
      const res = await (this.d.fetch ?? fetch)(`${srv.base}/api/tv/home${logins ? `?twitch=${encodeURIComponent(logins)}` : ''}`, {
        headers: { Authorization: `Bearer ${srv.token}` },
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await res.json()) as { ok: boolean; data?: { youtube?: YtVideo[]; twitch?: TwitchChannelInfo[] } };
      this.lastFetch = Date.now();
      if (!body.ok || !body.data) return;
      this.feed = { ...this.feed, youtube: youtubeCards(body.data.youtube || []), twitch: twitchCards(body.data.twitch || []) };
      this.emit('change', this.feed);
    } catch (e) {
      // an older server (no /api/tv/home) or no internet: the history still shows
      this.d.log?.(`[home] ${(e as Error).message}`);
    }
  }
}
