import crypto from 'node:crypto';
import type { YtChannel, YtComment, YtPlaylist, YtVideo } from '@tvbox/shared';

/**
 * YouTube on the phone through the official YouTube Data API v3 and Google OAuth, with the server
 * owner's own Google Cloud project. Each person connects their own YouTube account once; the
 * server keeps their refresh token and calls the API for them.
 *
 * What the API gives: subscriptions (and their new videos), your playlists, liked videos, search,
 * popular, comments, like / dislike. What it does not (and TVBox does not fake): the
 * recommendations feed, watch history, "Watch later".
 */
export interface YoutubeKeys {
  clientId: string;
  clientSecret: string;
}

export interface YoutubeAccountToken {
  refreshToken: string;
  channelId?: string;
  channelTitle?: string;
  avatar?: string;
  connectedAt: number;
}

type FetchFn = typeof fetch;

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
/** read the account + rate videos (youtube.readonly is not enough for likes) */
export const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';

export class YoutubeApi {
  private access = new Map<string, { token: string; expires: number }>();
  private cache = new Map<string, { at: number; data: unknown }>();

  constructor(
    private readonly keys: () => YoutubeKeys | null,
    private readonly tokens: { get: (accountId: string) => YoutubeAccountToken | null; set: (accountId: string, t: YoutubeAccountToken | null) => void },
    private readonly secret: string,
    private readonly redirectUri: () => string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  get configured(): boolean {
    return !!this.keys();
  }

  connected(accountId: string): YoutubeAccountToken | null {
    return this.tokens.get(accountId);
  }

  // ------------------------------------------------------------------ OAuth
  /** state = account + expiry, signed: the callback knows whose account it is without a session */
  private state(accountId: string): string {
    const body = Buffer.from(JSON.stringify({ a: accountId, e: Date.now() + 15 * 60_000, n: crypto.randomBytes(6).toString('hex') })).toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret).update(`yt|${body}`).digest('base64url');
    return `${body}.${sig}`;
  }

  readState(state: string): string | null {
    const [body, sig] = String(state || '').split('.');
    if (!body || !sig) return null;
    const want = crypto.createHmac('sha256', this.secret).update(`yt|${body}`).digest('base64url');
    if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
    try {
      const j = JSON.parse(Buffer.from(body, 'base64url').toString()) as { a: string; e: number };
      return j.e > Date.now() ? j.a : null;
    } catch {
      return null;
    }
  }

  authUrl(accountId: string): string {
    const k = this.keys();
    if (!k) throw new Error('youtube_not_configured');
    const q = new URLSearchParams({
      client_id: k.clientId,
      redirect_uri: this.redirectUri(),
      response_type: 'code',
      scope: YT_SCOPE,
      access_type: 'offline',
      // always get a refresh token, also when the account was connected before
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: this.state(accountId),
    });
    return `${AUTH}?${q}`;
  }

  /** The code from Google's redirect → the account's refresh token (+ its channel for the UI). */
  async finish(code: string, accountId: string): Promise<YoutubeAccountToken> {
    const k = this.keys();
    if (!k) throw new Error('youtube_not_configured');
    const res = await this.fetchFn(TOKEN, {
      method: 'POST',
      body: new URLSearchParams({ code, client_id: k.clientId, client_secret: k.clientSecret, redirect_uri: this.redirectUri(), grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(15000),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !j.access_token) throw new Error(j.error === 'invalid_client' ? 'youtube_bad_keys' : 'youtube_auth_failed');
    if (!j.refresh_token) throw new Error('youtube_no_refresh');
    this.access.set(accountId, { token: j.access_token, expires: Date.now() + Math.max(60, (j.expires_in || 3600) - 120) * 1000 });
    const t: YoutubeAccountToken = { refreshToken: j.refresh_token, connectedAt: Date.now() };
    try {
      const me = await this.api<{ items?: { id: string; snippet: { title: string; thumbnails?: Thumbs } }[] }>(accountId, '/channels?part=snippet&mine=true', t);
      const ch = me.items?.[0];
      if (ch) Object.assign(t, { channelId: ch.id, channelTitle: ch.snippet.title, avatar: thumb(ch.snippet.thumbnails) });
    } catch {
      // an account without a channel: fine, everything else works
    }
    this.tokens.set(accountId, t);
    return t;
  }

  disconnect(accountId: string): void {
    const t = this.tokens.get(accountId);
    this.tokens.set(accountId, null);
    this.access.delete(accountId);
    for (const k of this.cache.keys()) if (k.startsWith(`${accountId}|`)) this.cache.delete(k);
    // tell Google too (best effort)
    if (t) void this.fetchFn(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refreshToken)}`, { method: 'POST' }).catch(() => undefined);
  }

  private async accessToken(accountId: string, t: YoutubeAccountToken): Promise<string> {
    const have = this.access.get(accountId);
    if (have && have.expires > Date.now()) return have.token;
    const k = this.keys();
    if (!k) throw new Error('youtube_not_configured');
    const res = await this.fetchFn(TOKEN, {
      method: 'POST',
      body: new URLSearchParams({ client_id: k.clientId, client_secret: k.clientSecret, refresh_token: t.refreshToken, grant_type: 'refresh_token' }),
      signal: AbortSignal.timeout(15000),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !j.access_token) {
      // revoked / expired consent: the person connects again
      if (j.error === 'invalid_grant') this.tokens.set(accountId, null);
      throw new Error(j.error === 'invalid_grant' ? 'youtube_reconnect' : 'youtube_auth_failed');
    }
    this.access.set(accountId, { token: j.access_token, expires: Date.now() + Math.max(60, (j.expires_in || 3600) - 120) * 1000 });
    return j.access_token;
  }

  private async api<T>(accountId: string, p: string, t?: YoutubeAccountToken, init?: { method?: string; ttl?: number }): Promise<T> {
    const tok = t || this.tokens.get(accountId);
    if (!tok) throw new Error('youtube_not_connected');
    const method = init?.method || 'GET';
    const key = `${accountId}|${p}`;
    const ttl = init?.ttl ?? 120_000;
    if (method === 'GET' && ttl > 0) {
      const hit = this.cache.get(key);
      if (hit && Date.now() - hit.at < ttl) return hit.data as T;
    }
    const access = await this.accessToken(accountId, tok);
    const res = await this.fetchFn(`${API}${p}`, { method, headers: { Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(15000) });
    if (res.status === 204) return undefined as T;
    const j = (await res.json().catch(() => ({}))) as T & { error?: { errors?: { reason?: string }[]; message?: string } };
    if (!res.ok) {
      const reason = j.error?.errors?.[0]?.reason || '';
      if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') throw new Error('youtube_quota');
      if (reason === 'commentsDisabled') throw new Error('youtube_comments_disabled');
      if (res.status === 401) this.access.delete(accountId);
      throw new Error(res.status === 403 ? 'youtube_forbidden' : `youtube_http_${res.status}`);
    }
    if (method === 'GET' && ttl > 0) {
      this.cache.set(key, { at: Date.now(), data: j });
      if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value as string);
    }
    return j;
  }

  /** Details (duration, views) for up to 50 videos at once — 1 quota unit */
  private async videos(accountId: string, ids: string[]): Promise<YtVideo[]> {
    const out: YtVideo[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      if (!chunk.length) continue;
      const r = await this.api<{ items?: RawVideo[] }>(accountId, `/videos?part=snippet,contentDetails,statistics&id=${chunk.join(',')}`, undefined, { ttl: 600_000 });
      const byId = new Map((r.items || []).map((v) => [v.id, videoOf(v)]));
      for (const id of chunk) {
        const v = byId.get(id);
        if (v) out.push(v);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ what the phone shows
  /** New videos from your subscriptions (the API's substitute for the home feed). */
  async feed(accountId: string): Promise<YtVideo[]> {
    const subs = await this.subscriptions(accountId);
    // the channels' "uploads" playlists (1 unit per 50 channels), then each one's newest (1 unit each)
    const ids = subs.slice(0, 60).map((s) => s.id);
    const uploads: string[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.api<{ items?: { contentDetails: { relatedPlaylists: { uploads: string } } }[] }>(accountId, `/channels?part=contentDetails&id=${ids.slice(i, i + 50).join(',')}`, undefined, { ttl: 6 * 3600_000 });
      for (const c of r.items || []) uploads.push(c.contentDetails.relatedPlaylists.uploads);
    }
    const lists = await Promise.all(
      uploads.map((pl) =>
        this.api<{ items?: { contentDetails: { videoId: string; videoPublishedAt?: string } }[] }>(accountId, `/playlistItems?part=contentDetails&maxResults=5&playlistId=${pl}`, undefined, { ttl: 15 * 60_000 })
          .then((r) => r.items || [])
          .catch(() => []),
      ),
    );
    const recent = lists
      .flat()
      .map((x) => x.contentDetails)
      .filter((x) => x.videoPublishedAt)
      .sort((a, b) => Date.parse(b.videoPublishedAt!) - Date.parse(a.videoPublishedAt!))
      .slice(0, 60)
      .map((x) => x.videoId);
    return this.videos(accountId, recent);
  }

  async subscriptions(accountId: string): Promise<YtChannel[]> {
    const out: YtChannel[] = [];
    let page = '';
    for (let i = 0; i < 4; i++) {
      const r = await this.api<{ items?: { snippet: { title: string; resourceId: { channelId: string }; thumbnails?: Thumbs } }[]; nextPageToken?: string }>(
        accountId,
        `/subscriptions?part=snippet&mine=true&maxResults=50&order=relevance${page ? `&pageToken=${page}` : ''}`,
        undefined,
        { ttl: 30 * 60_000 },
      );
      for (const s of r.items || []) out.push({ id: s.snippet.resourceId.channelId, title: s.snippet.title, avatar: thumb(s.snippet.thumbnails) });
      if (!r.nextPageToken) break;
      page = r.nextPageToken;
    }
    return out;
  }

  async playlists(accountId: string): Promise<YtPlaylist[]> {
    const r = await this.api<{ items?: { id: string; snippet: { title: string; thumbnails?: Thumbs }; contentDetails: { itemCount: number } }[] }>(accountId, '/playlists?part=snippet,contentDetails&mine=true&maxResults=50');
    const own = (r.items || []).map((p) => ({ id: p.id, title: p.snippet.title, count: p.contentDetails.itemCount, thumb: thumb(p.snippet.thumbnails) }));
    return [{ id: 'liked', title: 'Понравившиеся', count: -1 }, ...own];
  }

  async playlist(accountId: string, id: string, pageToken?: string): Promise<{ videos: YtVideo[]; next?: string }> {
    if (id === 'liked') {
      const r = await this.api<{ items?: RawVideo[]; nextPageToken?: string }>(accountId, `/videos?part=snippet,contentDetails,statistics&myRating=like&maxResults=40${pageToken ? `&pageToken=${pageToken}` : ''}`, undefined, { ttl: 60_000 });
      return { videos: (r.items || []).map(videoOf), next: r.nextPageToken };
    }
    if (!/^[\w-]{10,64}$/.test(id)) throw new Error('bad_playlist');
    const r = await this.api<{ items?: { contentDetails: { videoId: string } }[]; nextPageToken?: string }>(accountId, `/playlistItems?part=contentDetails&maxResults=40&playlistId=${id}${pageToken ? `&pageToken=${pageToken}` : ''}`);
    return { videos: await this.videos(accountId, (r.items || []).map((x) => x.contentDetails.videoId)), next: r.nextPageToken };
  }

  async channel(accountId: string, id: string): Promise<{ channel: YtChannel; videos: YtVideo[] }> {
    if (!/^UC[\w-]{22}$/.test(id)) throw new Error('bad_channel');
    const r = await this.api<{ items?: { id: string; snippet: { title: string; description?: string; thumbnails?: Thumbs }; contentDetails: { relatedPlaylists: { uploads: string } }; statistics?: { subscriberCount?: string } }[] }>(
      accountId,
      `/channels?part=snippet,contentDetails,statistics&id=${id}`,
      undefined,
      { ttl: 3600_000 },
    );
    const c = r.items?.[0];
    if (!c) throw new Error('not_found');
    const list = await this.playlist(accountId, c.contentDetails.relatedPlaylists.uploads);
    return { channel: { id: c.id, title: c.snippet.title, avatar: thumb(c.snippet.thumbnails), subscribers: Number(c.statistics?.subscriberCount || 0) || undefined }, videos: list.videos };
  }

  /** Search costs 100 of the 10 000 daily units: answers are kept for an hour. */
  async search(accountId: string, q: string): Promise<YtVideo[]> {
    const s = q.trim().slice(0, 100);
    if (!s) return [];
    const r = await this.api<{ items?: { id: { videoId?: string } }[] }>(accountId, `/search?part=id&type=video&maxResults=30&q=${encodeURIComponent(s)}`, undefined, { ttl: 3600_000 });
    return this.videos(accountId, (r.items || []).map((x) => x.id.videoId).filter((x): x is string => !!x));
  }

  async popular(accountId: string, region: string): Promise<YtVideo[]> {
    const rc = /^[A-Z]{2}$/.test(region) ? region : 'US';
    const r = await this.api<{ items?: RawVideo[] }>(accountId, `/videos?part=snippet,contentDetails,statistics&chart=mostPopular&maxResults=40&regionCode=${rc}`, undefined, { ttl: 30 * 60_000 });
    return (r.items || []).map(videoOf);
  }

  /** One video with its description and your like / dislike */
  async video(accountId: string, id: string): Promise<YtVideo & { rating: 'like' | 'dislike' | 'none' }> {
    if (!/^[\w-]{11}$/.test(id)) throw new Error('bad_video');
    const [v, rating] = await Promise.all([
      this.api<{ items?: RawVideo[] }>(accountId, `/videos?part=snippet,contentDetails,statistics&id=${id}`, undefined, { ttl: 300_000 }),
      this.api<{ items?: { rating: string }[] }>(accountId, `/videos/getRating?id=${id}`, undefined, { ttl: 0 }),
    ]);
    const raw = v.items?.[0];
    if (!raw) throw new Error('not_found');
    const r = rating.items?.[0]?.rating;
    return { ...videoOf(raw), description: raw.snippet.description, rating: r === 'like' || r === 'dislike' ? r : 'none' };
  }

  async rate(accountId: string, id: string, rating: 'like' | 'dislike' | 'none'): Promise<void> {
    if (!/^[\w-]{11}$/.test(id)) throw new Error('bad_video');
    await this.api(accountId, `/videos/rate?id=${id}&rating=${rating}`, undefined, { method: 'POST', ttl: 0 });
    // "liked" changes with it
    for (const k of this.cache.keys()) if (k.startsWith(`${accountId}|/videos?`) && k.includes('myRating=like')) this.cache.delete(k);
  }

  async comments(accountId: string, id: string, pageToken?: string): Promise<{ comments: YtComment[]; next?: string }> {
    if (!/^[\w-]{11}$/.test(id)) throw new Error('bad_video');
    const r = await this.api<{
      items?: { id: string; snippet: { totalReplyCount: number; topLevelComment: { snippet: { authorDisplayName: string; authorProfileImageUrl?: string; textOriginal: string; likeCount: number; publishedAt: string } } } }[];
      nextPageToken?: string;
    }>(accountId, `/commentThreads?part=snippet&videoId=${id}&order=relevance&maxResults=30&textFormat=plainText${pageToken ? `&pageToken=${pageToken}` : ''}`, undefined, { ttl: 300_000 });
    return {
      comments: (r.items || []).map((c) => {
        const s = c.snippet.topLevelComment.snippet;
        return { id: c.id, author: s.authorDisplayName, avatar: s.authorProfileImageUrl, text: s.textOriginal, likes: s.likeCount, publishedAt: s.publishedAt, replies: c.snippet.totalReplyCount };
      }),
      next: r.nextPageToken,
    };
  }
}

interface Thumbs {
  default?: { url: string };
  medium?: { url: string };
  high?: { url: string };
  maxres?: { url: string };
}
interface RawVideo {
  id: string;
  snippet: { title: string; channelId: string; channelTitle: string; publishedAt: string; description?: string; thumbnails?: Thumbs; liveBroadcastContent?: string };
  contentDetails?: { duration?: string };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
}

const thumb = (t?: Thumbs) => t?.high?.url || t?.medium?.url || t?.default?.url;

/** ISO 8601 duration (PT1H2M3S) → seconds */
export function isoDuration(s?: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || '');
  if (!m) return 0;
  return Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
}

function videoOf(v: RawVideo): YtVideo {
  return {
    id: v.id,
    title: v.snippet.title,
    channelId: v.snippet.channelId,
    channel: v.snippet.channelTitle,
    publishedAt: v.snippet.publishedAt,
    thumb: v.snippet.thumbnails?.maxres?.url ? `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg` : thumb(v.snippet.thumbnails) || `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
    duration: isoDuration(v.contentDetails?.duration),
    views: Number(v.statistics?.viewCount || 0) || undefined,
    likes: Number(v.statistics?.likeCount || 0) || undefined,
    comments: v.statistics?.commentCount !== undefined ? Number(v.statistics.commentCount) : undefined,
    live: v.snippet.liveBroadcastContent === 'live' || undefined,
  };
}
