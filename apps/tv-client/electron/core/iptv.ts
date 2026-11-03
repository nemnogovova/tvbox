import fs from 'node:fs';
import path from 'node:path';
import { searchScore, type IptvBrowsePayload, type IptvBrowseResult, type IptvChannel, type IptvFacet, type IptvHealth, type IptvPlaylist } from '@tvbox/shared';

/**
 * TV channels "out of the box": the open, community-kept list of free channels (iptv-org)
 * plus the user's own M3U playlists. The point is not a list of 10 000 links but a TV that
 * shows working, interesting channels first — so every stream that is shown gets checked,
 * and the ones that answer quickly go to the top.
 */

const API = 'https://iptv-org.github.io/api';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const HEALTH_TTL = 6 * 60 * 60 * 1000;
const BAD_TTL = 60 * 60 * 1000;

export interface IptvStream {
  url: string;
  quality?: string;
  userAgent?: string;
  referrer?: string;
}

export interface ChannelRec {
  id: string;
  name: string;
  logo?: string;
  country?: string;
  categories: string[];
  streams: IptvStream[];
  playlist?: string;
  /** other names (searchable): the Latin one when the shown name is Cyrillic, and back */
  alt?: string[];
}

type FetchFn = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>;

// ------------------------------------------------------------------ pure helpers (tested)

export const CATEGORY_NAMES: Record<string, string> = {
  general: 'Общие',
  news: 'Новости',
  movies: 'Кино',
  series: 'Сериалы',
  entertainment: 'Развлечения',
  kids: 'Детям',
  animation: 'Мультфильмы',
  music: 'Музыка',
  sports: 'Спорт',
  documentary: 'Документальные',
  education: 'Познавательные',
  science: 'Наука',
  culture: 'Культура',
  comedy: 'Юмор',
  family: 'Семейные',
  lifestyle: 'Стиль жизни',
  travel: 'Путешествия',
  cooking: 'Кулинария',
  outdoor: 'Природа',
  auto: 'Авто',
  business: 'Бизнес',
  classic: 'Классика',
  weather: 'Погода',
  relax: 'Релакс',
  religious: 'Религия',
  legislative: 'Парламент',
  public: 'Общественные',
  shop: 'Магазины',
};

/** What people turn the TV on for — these come first. */
const INTEREST: Record<string, number> = {
  movies: 10, series: 9, news: 9, kids: 8, animation: 8, entertainment: 8, documentary: 7, music: 7, sports: 7, science: 6,
  comedy: 6, family: 6, culture: 5, travel: 5, education: 5, outdoor: 4, cooking: 4, auto: 4, general: 4, lifestyle: 3,
  classic: 3, business: 2, weather: 1, relax: 2, public: 1, religious: 0, legislative: 0, shop: -5, interactive: -5,
};

const QUALITY: Record<string, number> = { '2160p': 6, '1080p': 5, '1080i': 5, '720p': 4, '576p': 3, '576i': 3, '540p': 3, '480p': 2, '360p': 1 };

/** The TV language decides whose channels come first. */
export function countryForLanguage(lang: string): string {
  const l = (lang || '').toLowerCase();
  if (l.startsWith('ru')) return 'RU';
  if (l.startsWith('sr')) return 'RS';
  if (l.startsWith('uk')) return 'UA';
  if (l.startsWith('de')) return 'DE';
  const region = /-([a-z]{2})$/i.exec(lang || '');
  return region ? region[1].toUpperCase() : 'US';
}

/** Parse an M3U / M3U8 channel list (#EXTINF lines with tvg-* attributes). */
export function parseM3u(text: string, playlistId: string, playlistName?: string): ChannelRec[] {
  const out: ChannelRec[] = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let info: { name: string; logo?: string; group?: string; country?: string; ua?: string; ref?: string } | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = (k: string) => new RegExp(`${k}="([^"]*)"`, 'i').exec(line)?.[1]?.trim() || undefined;
      const comma = line.lastIndexOf(',');
      const name = (comma >= 0 ? line.slice(comma + 1) : '').trim() || attr('tvg-name') || 'Канал';
      info = { name, logo: attr('tvg-logo'), group: attr('group-title'), country: attr('tvg-country')?.slice(0, 2).toUpperCase(), ua: attr('http-user-agent'), ref: attr('http-referrer') };
      continue;
    }
    if (line.startsWith('#EXTVLCOPT:') && info) {
      const m = /^#EXTVLCOPT:http-(user-agent|referrer)=(.+)$/i.exec(line);
      if (m) {
        if (m[1].toLowerCase() === 'user-agent') info.ua = m[2].trim();
        else info.ref = m[2].trim();
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!/^https?:\/\//i.test(line)) {
      info = null;
      continue;
    }
    const i = info || { name: line.split('/').pop() || 'Канал' };
    const quality = /\b(2160|1080|720|576|540|480|360)[pi]\b/i.exec(i.name)?.[0]?.toLowerCase();
    out.push({
      id: `own:${playlistId}:${out.length}`,
      name: i.name.replace(/\s*\((2160|1080|720|576|540|480|360)[pi]\)\s*/i, ' ').trim(),
      logo: i.logo && /^https?:\/\//.test(i.logo) ? i.logo : undefined,
      country: i.country,
      categories: i.group ? i.group.split(';').map((g) => g.trim()).filter(Boolean) : [],
      streams: [{ url: line, quality, userAgent: i.ua, referrer: i.ref }],
      playlist: playlistName,
    });
    info = null;
  }
  return out;
}

/** Join the iptv-org API tables into channels with streams and a logo. */
export function buildOpenChannels(channels: unknown[], streams: unknown[], logos: unknown[]): ChannelRec[] {
  const logo = new Map<string, { url: string; score: number }>();
  for (const l of logos as { channel?: string; url?: string; width?: number; in_use?: boolean; feed?: string | null }[]) {
    if (!l?.channel || !l.url || l.in_use === false) continue;
    const score = (l.feed ? 0 : 1000) + Math.min(999, l.width || 0);
    const prev = logo.get(l.channel);
    if (!prev || score > prev.score) logo.set(l.channel, { url: l.url, score });
  }
  const byChannel = new Map<string, IptvStream[]>();
  for (const s of streams as { channel?: string | null; url?: string; quality?: string | null; user_agent?: string | null; referrer?: string | null }[]) {
    if (!s?.channel || !s.url || !/^https?:\/\//.test(s.url)) continue;
    const list = byChannel.get(s.channel) || [];
    list.push({ url: s.url, quality: s.quality || undefined, userAgent: s.user_agent || undefined, referrer: s.referrer || undefined });
    byChannel.set(s.channel, list);
  }
  const out: ChannelRec[] = [];
  for (const c of channels as { id: string; name: string; alt_names?: string[]; country?: string; categories?: string[]; is_nsfw?: boolean; closed?: string | null }[]) {
    if (!c?.id || c.is_nsfw || c.closed) continue;
    const st = byChannel.get(c.id);
    if (!st?.length) continue;
    const cats = (c.categories || []).filter((x) => x !== 'xxx');
    st.sort((a, b) => (QUALITY[b.quality || ''] || 0) - (QUALITY[a.quality || ''] || 0));
    // "Dom kino Premium" is "Дом кино Премиум" for the people who watch it
    const alts = (c.alt_names || []).filter((x) => typeof x === 'string' && x.trim());
    const local = /[а-яё]/i.test(c.name) ? null : alts.find((x) => /[а-яёђћџљњ]/i.test(x));
    const name = local || c.name;
    const alt = [c.name, ...alts].filter((x) => x !== name);
    out.push({ id: `open:${c.id}`, name, country: c.country, categories: cats, streams: st, logo: logo.get(c.id)?.url, ...(alt.length ? { alt } : {}) });
  }
  return out;
}

/** Best match among a channel's names. */
export function nameScore(c: Pick<ChannelRec, 'name' | 'alt'>, query: string): number {
  return Math.max(searchScore(c.name, query), ...(c.alt || []).map((a) => searchScore(a, query) * 0.9));
}

export interface Health {
  ok: boolean;
  ms: number;
  at: number;
}

/** Order for a list: checked & fast first, then interesting, with a logo, in good quality; broken last. */
export function rankChannels(list: ChannelRec[], health: (c: ChannelRec) => { h: IptvHealth; ms?: number }, query?: string): ChannelRec[] {
  const scored = list.map((c) => {
    const hh = health(c);
    const interest = Math.max(0, ...c.categories.map((x) => INTEREST[x] ?? 3));
    const quality = Math.max(0, ...c.streams.map((s) => QUALITY[s.quality || ''] || 0));
    const q = query ? nameScore(c, query) : 0;
    const healthScore = hh.h === 'ok' ? 40 - Math.min(20, Math.round((hh.ms || 0) / 250)) : hh.h === 'bad' ? -100 : 0;
    return { c, s: q * 10 + healthScore + interest * 2 + quality * 2 + (c.logo ? 6 : 0) };
  });
  return scored.sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name)).map((x) => x.c);
}

/**
 * HLS playlists point at other playlists, segments, keys: every such address goes through the
 * local proxy too (so the stream's own headers and CORS never get in the way of the TV player).
 */
export function rewriteHls(text: string, baseUrl: string, proxy: (absUrl: string) => string): string {
  const abs = (u: string) => {
    try {
      return new URL(u, baseUrl).toString();
    } catch {
      return u;
    }
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_m, u: string) => `URI="${proxy(abs(u))}"`);
      return proxy(abs(t));
    })
    .join('\n');
}

export const isHlsText = (body: string) => body.trimStart().startsWith('#EXTM3U');

// ------------------------------------------------------------------ service

interface OpenCache {
  at: number;
  channels: ChannelRec[];
}

export class IptvService {
  private open: ChannelRec[] = [];
  private openAt = 0;
  private loading: Promise<void> | null = null;
  private own = new Map<string, { pl: IptvPlaylist; channels: ChannelRec[] }>();
  private health = new Map<string, Health>();
  private checking = new Set<string>();
  private readonly cacheFile: string;
  private readonly healthFile: string;
  private saveTimer: NodeJS.Timeout | null = null;
  /** The list the user last looked at: channel up / down follows it */
  private lastList: string[] = [];

  constructor(
    private readonly dir: string,
    private readonly fetchFn: FetchFn = fetch,
    private readonly playlists: { get: () => IptvPlaylist[]; set: (list: IptvPlaylist[]) => void } = { get: () => [], set: () => undefined },
    /** The country the user picked last: every phone opens the list there, it survives restarts */
    private readonly countryPref: { get: () => string | null; set: (c: string) => void } = { get: () => null, set: () => undefined },
  ) {
    this.cacheFile = path.join(dir, 'iptv-open.json');
    this.healthFile = path.join(dir, 'iptv-health.json');
    try {
      const c = JSON.parse(fs.readFileSync(this.cacheFile, 'utf-8')) as OpenCache;
      if (Array.isArray(c.channels)) {
        this.open = c.channels;
        this.openAt = c.at || 0;
      }
    } catch {
      // first start
    }
    try {
      const h = JSON.parse(fs.readFileSync(this.healthFile, 'utf-8')) as Record<string, Health>;
      for (const [k, v] of Object.entries(h)) if (Date.now() - v.at < HEALTH_TTL) this.health.set(k, v);
    } catch {
      // nothing checked yet
    }
  }

  /** Download the open list if it is missing or a day old (in the background when there is a cached one). */
  ensureOpen(): Promise<void> {
    if (this.open.length && Date.now() - this.openAt < CACHE_TTL) return Promise.resolve();
    if (!this.loading) {
      this.loading = this.fetchOpen()
        .catch((e) => console.error('[iptv] open list', (e as Error).message))
        .finally(() => (this.loading = null));
    }
    // a day-old list is still good to show while the new one downloads
    return this.open.length ? Promise.resolve() : this.loading;
  }

  private async fetchOpen(): Promise<void> {
    const get = async (name: string) => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 60_000);
      try {
        const r = await this.fetchFn(`${API}/${name}.json`, { signal: ctl.signal });
        if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
        return (await r.json()) as unknown[];
      } finally {
        clearTimeout(t);
      }
    };
    const [channels, streams, logos] = await Promise.all([get('channels'), get('streams'), get('logos').catch(() => [])]);
    const list = buildOpenChannels(channels, streams, logos);
    if (!list.length) throw new Error('empty list');
    this.open = list;
    this.openAt = Date.now();
    await fs.promises.writeFile(this.cacheFile, JSON.stringify({ at: this.openAt, channels: list } satisfies OpenCache));
    console.log(`[iptv] open list: ${list.length} channels`);
  }

  // ---- own playlists
  async loadPlaylists(): Promise<void> {
    for (const pl of this.playlists.get()) await this.fetchPlaylist(pl).catch(() => undefined);
  }

  private async fetchPlaylist(pl: IptvPlaylist): Promise<IptvPlaylist> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 30_000);
    try {
      const r = await this.fetchFn(pl.url, { signal: ctl.signal, headers: { 'User-Agent': 'TVBox' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const text = await r.text();
      const channels = parseM3u(text, pl.id, pl.name);
      if (!channels.length) throw new Error('not_a_playlist');
      const next = { ...pl, channels: channels.length, error: undefined };
      this.own.set(pl.id, { pl: next, channels });
      return next;
    } catch (e) {
      const msg = (e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message || 'error';
      const next = { ...pl, error: msg };
      this.own.set(pl.id, { pl: next, channels: this.own.get(pl.id)?.channels || [] });
      return next;
    } finally {
      clearTimeout(t);
    }
  }

  async addPlaylist(url: string, name?: string): Promise<IptvPlaylist> {
    const u = url.trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('bad_url');
    const id = Math.random().toString(36).slice(2, 10);
    let host = 'Плейлист';
    try {
      host = new URL(u).hostname;
    } catch {
      // keep
    }
    const pl = await this.fetchPlaylist({ id, name: (name || '').trim().slice(0, 60) || host, url: u, channels: 0 });
    if (pl.error) {
      this.own.delete(id);
      throw new Error(pl.error === 'not_a_playlist' ? 'not_a_playlist' : 'playlist_unreachable');
    }
    this.playlists.set([...this.playlists.get(), { ...pl, error: undefined }]);
    return pl;
  }

  removePlaylist(id: string): void {
    this.own.delete(id);
    this.playlists.set(this.playlists.get().filter((p) => p.id !== id));
  }

  // ---- browsing
  private all(): ChannelRec[] {
    const own = [...this.own.values()].flatMap((x) => x.channels);
    return [...own, ...this.open];
  }

  get(id: string): ChannelRec | undefined {
    if (id.startsWith('own:')) {
      const pl = id.split(':')[1];
      return this.own.get(pl)?.channels.find((c) => c.id === id);
    }
    return this.open.find((c) => c.id === id);
  }

  healthOf(c: ChannelRec): { h: IptvHealth; ms?: number } {
    let best: Health | null = null;
    let bad = 0;
    for (const s of c.streams) {
      const h = this.health.get(s.url);
      if (!h) continue;
      if (h.ok && (!best || h.ms < best.ms)) best = h;
      if (!h.ok) bad++;
    }
    if (best) return { h: 'ok', ms: best.ms };
    return bad === c.streams.length ? { h: 'bad' } : { h: 'unknown' };
  }

  async browse(p: IptvBrowsePayload, language: string): Promise<IptvBrowseResult> {
    // first start: wait a little for the open list, then answer "loading" and let the remote ask again
    await Promise.race([this.ensureOpen(), new Promise((r) => setTimeout(r, 8000))]);
    const loading = !this.open.length && !!this.loading;
    const picked = typeof p.country === 'string' && /^([A-Z]{2}|all)$/.test(p.country) ? p.country : undefined;
    if (picked && picked !== this.countryPref.get()) this.countryPref.set(picked);
    const country = picked || this.countryPref.get() || countryForLanguage(language);
    const playlists = this.playlists.get().map((pl) => this.own.get(pl.id)?.pl || pl);
    let list = this.all();
    if (p.playlist) list = list.filter((c) => c.id.startsWith(`own:${p.playlist}:`));
    // own playlists are always "here": they have no country
    else if (country !== 'all') list = list.filter((c) => c.id.startsWith('own:') || c.country === country);
    const q = (p.query || '').trim();
    if (q) list = list.filter((c) => nameScore(c, q) > 0);

    const catCount = new Map<string, number>();
    for (const c of list) for (const cat of c.categories) catCount.set(cat, (catCount.get(cat) || 0) + 1);
    const categories: IptvFacet[] = [...catCount.entries()]
      .map(([id, count]) => ({ id, name: CATEGORY_NAMES[id] || id, count }))
      .sort((a, b) => (INTEREST[b.id] ?? 3) - (INTEREST[a.id] ?? 3) || b.count - a.count);
    if (p.category) list = list.filter((c) => c.categories.includes(p.category!));

    const countryCount = new Map<string, number>();
    for (const c of this.open) if (c.country) countryCount.set(c.country, (countryCount.get(c.country) || 0) + 1);
    const countries: IptvFacet[] = [...countryCount.entries()].map(([id, count]) => ({ id, name: id, count })).sort((a, b) => b.count - a.count);

    const ranked = rankChannels(list, (c) => this.healthOf(c), q || undefined);
    const offset = Math.max(0, p.offset || 0);
    const limit = Math.min(200, Math.max(1, p.limit || 60));
    const page = ranked.slice(offset, offset + limit);
    if (!q) this.lastList = ranked.slice(0, 500).map((c) => c.id);
    // check what is on screen (and a little ahead): the order gets better with every look
    const toCheck = page.filter((c) => this.healthOf(c).h === 'unknown');
    void this.check(toCheck.slice(0, 40));
    return {
      channels: page.map((c) => this.view(c)),
      total: ranked.length,
      country,
      categories,
      countries,
      playlists,
      loading,
      checking: toCheck.some((c) => c.streams.some((s) => this.checking.has(s.url))) || toCheck.length > 0,
    };
  }

  view(c: ChannelRec): IptvChannel {
    const h = this.healthOf(c);
    return {
      id: c.id,
      name: c.name,
      logo: c.logo,
      country: c.country,
      categories: c.categories,
      quality: c.streams[0]?.quality,
      health: h.h,
      ms: h.ms,
      playlist: c.playlist,
    };
  }

  /** The next / previous channel of the last list (wraps around); skips the dead ones. */
  neighbor(id: string, step: 1 | -1): ChannelRec | undefined {
    const list = this.lastList.length ? this.lastList : this.open.slice(0, 200).map((c) => c.id);
    const i = list.indexOf(id);
    for (let k = 1; k <= list.length; k++) {
      const next = this.get(list[(((i < 0 ? 0 : i) + step * k) % list.length + list.length) % list.length]);
      if (next && this.healthOf(next).h !== 'bad') return next;
    }
    return undefined;
  }

  /** Streams of a channel in the order to try them: working and fast first. */
  streamsFor(c: ChannelRec): IptvStream[] {
    const rank = (s: IptvStream) => {
      const h = this.health.get(s.url);
      return h ? (h.ok ? h.ms : 100_000) : 50_000;
    };
    return [...c.streams].sort((a, b) => rank(a) - rank(b));
  }

  markBad(url: string): void {
    this.health.set(url, { ok: false, ms: 0, at: Date.now() });
    this.saveSoon();
  }

  /** Is the stream alive? A playlist that answers with #EXTM3U (or a media stream) in time. */
  async probe(s: IptvStream): Promise<Health> {
    const started = Date.now();
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    let ok = false;
    try {
      const headers: Record<string, string> = {};
      if (s.userAgent) headers['User-Agent'] = s.userAgent;
      if (s.referrer) headers.Referer = s.referrer;
      const r = await this.fetchFn(s.url, { signal: ctl.signal, headers });
      if (r.ok) {
        const type = r.headers.get('content-type') || '';
        if (/video|octet-stream|mp2t/i.test(type) && !/mpegurl/i.test(type)) ok = true;
        else ok = isHlsText((await r.text()).slice(0, 2000));
      }
      try {
        ctl.abort();
      } catch {
        // done
      }
    } catch {
      ok = false;
    } finally {
      clearTimeout(t);
    }
    const h = { ok, ms: Date.now() - started, at: Date.now() };
    this.health.set(s.url, h);
    this.saveSoon();
    return h;
  }

  private async check(list: ChannelRec[]): Promise<void> {
    const jobs: IptvStream[] = [];
    for (const c of list) {
      // the first two streams are enough to know if the channel works
      for (const s of c.streams.slice(0, 2)) {
        const h = this.health.get(s.url);
        const fresh = h && Date.now() - h.at < (h.ok ? HEALTH_TTL : BAD_TTL);
        if (!fresh && !this.checking.has(s.url)) jobs.push(s);
      }
    }
    let i = 0;
    const worker = async () => {
      while (i < jobs.length) {
        const s = jobs[i++];
        this.checking.add(s.url);
        try {
          await this.probe(s);
        } finally {
          this.checking.delete(s.url);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, jobs.length) }, worker));
  }

  private saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const obj = Object.fromEntries([...this.health.entries()].filter(([, v]) => Date.now() - v.at < HEALTH_TTL));
      fs.promises.writeFile(this.healthFile, JSON.stringify(obj)).catch(() => undefined);
    }, 5000);
  }

  dispose(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
  }
}

// ------------------------------------------------------------------ local stream proxy

export function proxyUrl(base: string, s: IptvStream): string {
  return `${base}/iptv?u=${encodeURIComponent(s.url)}${s.userAgent ? `&ua=${encodeURIComponent(s.userAgent)}` : ''}${s.referrer ? `&ref=${encodeURIComponent(s.referrer)}` : ''}`;
}

/**
 * /iptv?u=…: fetches a channel's playlist / segment for the TV player. Playlists are rewritten
 * so their segments come through here too — with the headers the stream wants (User-Agent,
 * Referer) and without CORS getting in the way. Only the TVBox page itself can use it (the
 * media server listens on 127.0.0.1).
 */
export function iptvProxyRoute(base: string, fetchFn: FetchFn = fetch) {
  return async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, url: URL): Promise<void> => {
    const target = url.searchParams.get('u') || '';
    if (!/^https?:\/\//i.test(target)) return void res.writeHead(400).end();
    const ua = url.searchParams.get('ua') || undefined;
    const ref = url.searchParams.get('ref') || undefined;
    const headers: Record<string, string> = { 'User-Agent': ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36' };
    if (ref) headers.Referer = ref;
    if (req.headers.range) headers.Range = String(req.headers.range);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20_000);
    req.on('close', () => ctl.abort());
    try {
      const r = await fetchFn(target, { signal: ctl.signal, headers });
      const type = r.headers.get('content-type') || '';
      const finalUrl = r.url || target;
      const looksHls = /mpegurl/i.test(type) || /\.m3u8?(\?|$)/i.test(new URL(finalUrl).pathname + new URL(finalUrl).search);
      if (looksHls || !type) {
        const text = await r.text();
        if (isHlsText(text)) {
          const body = rewriteHls(text, finalUrl, (abs) => proxyUrl(base, { url: abs, userAgent: ua, referrer: ref }));
          res.writeHead(r.ok ? 200 : r.status, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' });
          return void res.end(body);
        }
        res.writeHead(r.status, { 'content-type': type || 'application/octet-stream', 'cache-control': 'no-store' });
        return void res.end(text);
      }
      const out: Record<string, string> = { 'content-type': type, 'cache-control': 'no-store' };
      for (const h of ['content-length', 'content-range', 'accept-ranges']) {
        const v = r.headers.get(h);
        if (v) out[h] = v;
      }
      res.writeHead(r.status, out);
      if (!r.body) return void res.end();
      const { Readable } = await import('node:stream');
      Readable.fromWeb(r.body as never)
        .on('error', () => res.destroy())
        .pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    } finally {
      clearTimeout(timer);
    }
  };
}
