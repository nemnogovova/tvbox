import type { TwitchChannelInfo } from '@tvbox/shared';

/**
 * Twitch through its official API (Helix) with the server's own application keys
 * (dev.twitch.tv → Applications). Used for search, popular streams and "who is live";
 * playback itself goes through Twitch's official embedded player on the TV.
 */
export interface TwitchKeys {
  clientId: string;
  clientSecret: string;
}

type FetchFn = typeof fetch;

const HELIX = 'https://api.twitch.tv/helix';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const CACHE_MS = 60_000;

export class TwitchApi {
  private token: { value: string; expires: number; forId: string } | null = null;
  private cache = new Map<string, { at: number; data: unknown }>();

  constructor(
    private readonly keys: () => TwitchKeys | null,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  get configured(): boolean {
    return !!this.keys();
  }

  /** Checks a pair of keys against Twitch (used before saving them). */
  async verify(k: TwitchKeys): Promise<boolean> {
    try {
      await this.requestToken(k);
      return true;
    } catch {
      return false;
    }
  }

  forget(): void {
    this.token = null;
    this.cache.clear();
  }

  private async requestToken(k: TwitchKeys): Promise<{ value: string; expires: number }> {
    const body = new URLSearchParams({ client_id: k.clientId, client_secret: k.clientSecret, grant_type: 'client_credentials' });
    const res = await this.fetchFn(TOKEN_URL, { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(res.status === 400 || res.status === 403 ? 'twitch_bad_keys' : `twitch_http_${res.status}`);
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new Error('twitch_bad_keys');
    return { value: j.access_token, expires: Date.now() + Math.max(60, (j.expires_in || 3600) - 300) * 1000 };
  }

  private async helix<T>(pathAndQuery: string, retry = true): Promise<T> {
    const k = this.keys();
    if (!k) throw new Error('twitch_not_configured');
    const hit = this.cache.get(pathAndQuery);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.data as T;
    if (!this.token || this.token.forId !== k.clientId || this.token.expires < Date.now()) this.token = { ...(await this.requestToken(k)), forId: k.clientId };
    const res = await this.fetchFn(`${HELIX}${pathAndQuery}`, {
      headers: { 'Client-Id': k.clientId, Authorization: `Bearer ${this.token.value}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 && retry) {
      this.token = null;
      return this.helix<T>(pathAndQuery, false);
    }
    if (!res.ok) throw new Error(`twitch_http_${res.status}`);
    const data = (await res.json()) as T;
    this.cache.set(pathAndQuery, { at: Date.now(), data });
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value as string);
    return data;
  }

  /** Channels by name; live ones first. */
  async search(query: string): Promise<TwitchChannelInfo[]> {
    const q = query.trim().slice(0, 80);
    if (!q) return [];
    const r = await this.helix<{ data: HelixSearchChannel[] }>(`/search/channels?first=20&query=${encodeURIComponent(q)}`);
    const list = r.data.map(
      (c): TwitchChannelInfo => ({
        login: c.broadcaster_login,
        name: c.display_name || c.broadcaster_login,
        live: !!c.is_live,
        title: c.is_live ? c.title : undefined,
        game: c.is_live ? c.game_name : undefined,
        avatar: c.thumbnail_url,
        image: c.thumbnail_url,
      }),
    );
    // live viewers / previews for the live ones
    const live = list.filter((c) => c.live).map((c) => c.login);
    if (live.length) {
      const streams = await this.streams(live).catch(() => [] as TwitchChannelInfo[]);
      const byLogin = new Map(streams.map((s) => [s.login, s]));
      for (const c of list) {
        const s = byLogin.get(c.login);
        if (s) Object.assign(c, { viewers: s.viewers, image: s.image, title: s.title, game: s.game });
      }
    }
    return list.sort((a, b) => Number(b.live) - Number(a.live) || (b.viewers || 0) - (a.viewers || 0));
  }

  /** The most watched live streams, in a language when given (ru, en…). */
  async top(language?: string): Promise<TwitchChannelInfo[]> {
    const lang = language && /^[a-z]{2}$/.test(language) ? `&language=${language}` : '';
    const r = await this.helix<{ data: HelixStream[] }>(`/streams?first=24${lang}`);
    return r.data.map(streamInfo);
  }

  /** Which of these channels are live now (with names and avatars for all of them). */
  async live(logins: string[]): Promise<TwitchChannelInfo[]> {
    const clean = [...new Set(logins.map((l) => l.toLowerCase()).filter((l) => /^[a-z0-9_]{3,25}$/.test(l)))].slice(0, 100);
    if (!clean.length) return [];
    const [streams, users] = await Promise.all([
      this.streams(clean),
      this.helix<{ data: HelixUser[] }>(`/users?${clean.map((l) => `login=${l}`).join('&')}`).then((r) => r.data),
    ]);
    const byLogin = new Map(streams.map((s) => [s.login, s]));
    return users.map((u) => {
      const s = byLogin.get(u.login);
      return s ? { ...s, avatar: u.profile_image_url } : { login: u.login, name: u.display_name || u.login, live: false, avatar: u.profile_image_url, image: u.profile_image_url };
    });
  }

  private async streams(logins: string[]): Promise<TwitchChannelInfo[]> {
    const r = await this.helix<{ data: HelixStream[] }>(`/streams?first=100&${logins.map((l) => `user_login=${l}`).join('&')}`);
    return r.data.map(streamInfo);
  }
}

interface HelixSearchChannel {
  broadcaster_login: string;
  display_name: string;
  is_live: boolean;
  title: string;
  game_name: string;
  thumbnail_url: string;
}
interface HelixStream {
  user_login: string;
  user_name: string;
  title: string;
  game_name: string;
  viewer_count: number;
  thumbnail_url: string;
}
interface HelixUser {
  login: string;
  display_name: string;
  profile_image_url: string;
}

function streamInfo(s: HelixStream): TwitchChannelInfo {
  return {
    login: s.user_login,
    name: s.user_name || s.user_login,
    live: true,
    title: s.title,
    game: s.game_name,
    viewers: s.viewer_count,
    image: s.thumbnail_url.replace('{width}', '640').replace('{height}', '360'),
  };
}
