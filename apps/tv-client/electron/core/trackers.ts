import type { TrackerSource } from '@tvbox/shared';

/**
 * Torrent search built into TVBox: open trackers and indexes that need no account.
 * Every source is a small parser with its mirrors; one that fails never holds up the others.
 */

export interface Raw {
  title: string;
  size: number;
  seeders: number;
  leechers: number;
  tracker: string;
  publishedAt?: number;
  magnet?: string;
  link?: string;
  infoHash?: string;
}

interface Source {
  id: string;
  name: string;
  /** what it covers, shown on the remote */
  note: string;
  hosts: string[];
  /** the site knows only latin titles: a Russian query would be a wasted request */
  latin?: boolean;
  search(host: string, query: string, video: boolean): Promise<Raw[]>;
}

// an honest name: a site that does not want programs can refuse, and then it is not used
export const UA = 'TVBox';
const TIMEOUT = 8_000;
/** once somebody has found something, how long to wait for the rest */
const GRACE = 4_000;
/** a source that did not answer (blocked in this network, down) is left alone for a while */
const REST = 10 * 60_000;

async function get(url: string, init: RequestInit = {}): Promise<Buffer> {
  // the timeout covers the body too
  const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, ...(init.headers || {}) }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—' };
export const htmlText = (html: string) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();

const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
export function parseSize(text: string): number {
  const m = /([\d.,]+)\s*([KMGT])?B/i.exec(text);
  return m ? Math.round(Number(m[1].replace(',', '.')) * (UNITS[(m[2] || '').toUpperCase()] || 1)) || 0 : 0;
}

/** v1 info hash of a magnet link: hex as is, base32 converted (so duplicates are recognised). */
export function magnetHash(magnet?: string): string | undefined {
  const h = /xt=urn:btih:([a-z0-9]+)/i.exec(magnet || '')?.[1];
  if (!h) return undefined;
  if (h.length !== 32) return h.toLowerCase();
  let bits = '';
  for (const c of h.toUpperCase()) bits += Math.max(0, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c)).toString(2).padStart(5, '0');
  return (bits.match(/.{4}/g) || []).map((b) => parseInt(b, 2).toString(16)).join('');
}

/** percent-encoding in windows-1251 (forms of old Russian forums) */
export function cp1251(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0) as number;
    const b = c < 0x80 ? c : c >= 0x410 && c <= 0x44f ? c - 0x350 : c === 0x401 ? 0xa8 : c === 0x451 ? 0xb8 : 0x20;
    out += /[A-Za-z0-9]/.test(ch) && c < 0x80 ? ch : '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

const NAMES: Record<string, string> = {
  rutracker: 'RuTracker', kinozal: 'Kinozal', rutor: 'Rutor', nnmclub: 'NNM-Club', megapeer: 'MegaPeer', bitru: 'BitRu', torrentby: 'Torrent.by',
  toloka: 'Toloka', mazepa: 'Mazepa', selezen: 'Selezen', korsars: 'Korsars', lostfilm: 'LostFilm', anidub: 'AniDub', anilibria: 'AniLibria', animelayer: 'AnimeLayer',
};

export function parseJacred(json: string): Raw[] {
  const body = JSON.parse(json) as { Results?: { Title?: string; Size?: number; Seeders?: number; Peers?: number; Tracker?: string; PublishDate?: string; MagnetUri?: string }[] };
  if (!Array.isArray(body.Results)) throw new Error('bad_answer');
  return body.Results.filter((r) => r.Title && r.MagnetUri?.startsWith('magnet:')).map((r) => ({
    title: String(r.Title),
    size: Number(r.Size) || 0,
    seeders: Number(r.Seeders) || 0,
    leechers: Number(r.Peers) || 0,
    tracker: (r.Tracker || 'jac.red').split(',').map((t) => NAMES[t.trim().toLowerCase()] || t.trim()).join(', '),
    publishedAt: Date.parse(r.PublishDate || '') || undefined,
    magnet: r.MagnetUri,
  }));
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export function parseRutor(html: string): Raw[] {
  if (!/id="index"/.test(html)) throw new Error('bad_answer');
  const out: Raw[] = [];
  for (const row of html.split(/<tr class="(?:gai|tum)">/).slice(1)) {
    const magnet = /href="(magnet:[^"]+)"/.exec(row)?.[1].replace(/&amp;/g, '&');
    const title = /href="\/torrent\/\d+[^"]*">([\s\S]*?)<\/a>/.exec(row)?.[1];
    if (!magnet || !title) continue;
    const d = /<td>(\d+)&nbsp;(\S+?)&nbsp;(\d+)<\/td>/.exec(row);
    const month = d ? MONTHS.indexOf(d[2].toLowerCase()) : -1;
    const n = (cls: string) => Number(new RegExp(`<span class="${cls}">([\\s\\S]*?)</span>`).exec(row)?.[1].replace(/<[^>]*>|&nbsp;/g, '').trim()) || 0;
    out.push({
      title: htmlText(title),
      size: parseSize((/>([\d.]+&nbsp;[KMGT]?B)</.exec(row)?.[1] || '').replace(/&nbsp;/g, ' ')),
      seeders: n('green'),
      leechers: n('red'),
      tracker: 'Rutor',
      publishedAt: d && month >= 0 ? Date.UTC(2000 + Number(d[3]), month, Number(d[1])) : undefined,
      magnet,
    });
  }
  return out;
}

export function parseNnm(html: string, host: string, video: boolean): Raw[] {
  if (!/tracker\.php/.test(html)) throw new Error('bad_answer');
  const out: Raw[] = [];
  for (const row of html.split(/<tr class="prow\d">/).slice(1)) {
    const t = /href="viewtopic\.php\?t=(\d+)"[^>]*>([\s\S]*?)<\/a>/.exec(row);
    // no "download" link: the release is not approved or closed
    if (!t || !/href="download\.php\?id=/.test(row)) continue;
    const forum = htmlText(/href="tracker\.php\?f=[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(row)?.[1] || '');
    if (video && /музык|саундтрек|soundtrack|lossless|игр[ыа]|книг|софт|soft|программ/i.test(forum)) continue;
    const u = Array.from(row.matchAll(/<u>(\d+)<\/u>/g)).map((m) => Number(m[1]));
    const n = (cls: string) => Number(new RegExp(`class="${cls}"><b>(\\d+)`).exec(row)?.[1]) || 0;
    out.push({
      title: htmlText(t[2]),
      size: u[0] || 0,
      seeders: n('seedmed'),
      leechers: n('leechmed'),
      tracker: 'NNM-Club',
      publishedAt: u[1] ? u[1] * 1000 : undefined,
      // the topic page carries the magnet link: IndexerClient.resolveLink opens it when the release is chosen
      link: `${host}/forum/viewtopic.php?t=${t[1]}`,
    });
  }
  return out;
}

export function parseKnaben(json: string): Raw[] {
  const body = JSON.parse(json) as { hits?: { title?: string; bytes?: number; seeders?: number; peers?: number; tracker?: string; date?: string; magnetUrl?: string; hash?: string }[] };
  if (!Array.isArray(body.hits)) throw new Error('bad_answer');
  return body.hits.filter((h) => h.title && h.magnetUrl?.startsWith('magnet:')).map((h) => ({
    title: String(h.title),
    size: Number(h.bytes) || 0,
    seeders: Number(h.seeders) || 0,
    leechers: Number(h.peers) || 0,
    tracker: h.tracker || 'Knaben',
    publishedAt: Date.parse(h.date || '') || undefined,
    magnet: h.magnetUrl,
    infoHash: h.hash,
  }));
}

const SOURCES: Source[] = [
  {
    id: 'jacred', name: 'JacRed', note: 'RuTracker, Kinozal и другие русские трекеры, без аккаунта', hosts: ['https://jac.red'],
    search: async (h, q) => parseJacred((await get(`${h}/api/v2.0/indexers/all/results?apikey=&Query=${encodeURIComponent(q)}`)).toString('utf-8')),
  },
  {
    id: 'rutor', name: 'Rutor', note: 'Русский открытый трекер, быстро появляются новинки', hosts: ['https://rutor.info', 'http://rutor.is'],
    // 100 = all the words in any order, 2 = most seeds first
    search: async (h, q) => parseRutor((await get(`${h}/search/0/0/100/2/${encodeURIComponent(q.replace(/[/\\]/g, ' '))}`)).toString('utf-8')),
  },
  {
    id: 'nnmclub', name: 'NNM-Club', note: 'Русский трекер: фильмы, сериалы, мультфильмы', hosts: ['https://nnmclub.to'],
    search: async (h, q, video) =>
      parseNnm(
        new TextDecoder('windows-1251').decode(
          await get(`${h}/forum/tracker.php`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `nm=${cp1251(q)}&o=10&s=2` }),
        ),
        h,
        video,
      ),
  },
  {
    id: 'knaben', name: 'Knaben', note: 'Зарубежные: The Pirate Bay, YTS, 1337x, Nyaa', hosts: ['https://api.knaben.org'], latin: true,
    search: async (h, q, video) =>
      parseKnaben(
        (
          await get(`${h}/v1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              search_type: '100%', search_field: 'title', query: q, order_by: 'seeders', order_direction: 'desc', size: 100, hide_unsafe: true, hide_xxx: true,
              // TV, movies, anime
              ...(video ? { categories: [2000000, 3000000, 6000000] } : {}),
            }),
          })
        ).toString('utf-8'),
      ),
  },
];

const reason = (e: unknown) => {
  const x = e as Error & { cause?: { code?: string } };
  if (x.name === 'TimeoutError' || x.name === 'AbortError') return 'не ответил вовремя';
  if (x.message === 'bad_answer' || x.name === 'SyntaxError') return 'сайт изменился, нужна новая версия TVBox';
  if (/^HTTP /.test(x.message)) return `сайт ответил ошибкой ${x.message.slice(5)}`;
  return 'сайт недоступен из этой сети';
};

export class BuiltinTrackers {
  /** mirror that answered last, per source */
  private host = new Map<string, string>();
  private resting = new Map<string, number>();

  constructor(private readonly off: () => string[] | undefined, private readonly sources: Source[] = SOURCES) {}

  get enabled(): Source[] {
    const off = this.off() || [];
    return this.sources.filter((s) => !off.includes(s.id));
  }

  static known(ids: unknown): string[] {
    return Array.isArray(ids) ? SOURCES.map((s) => s.id).filter((id) => ids.includes(id)) : [];
  }

  list(): TrackerSource[] {
    const on = this.enabled;
    return this.sources.map((s) => ({ id: s.id, name: s.name, note: s.note, enabled: on.includes(s) }));
  }

  private async ask(s: Source, q: string, video: boolean): Promise<Raw[]> {
    const last = this.host.get(s.id);
    const hosts = last ? [last, ...s.hosts.filter((h) => h !== last)] : s.hosts;
    let error: unknown;
    for (const h of hosts) {
      try {
        const r = await s.search(h, q, video);
        this.host.set(s.id, h);
        return r;
      } catch (e) {
        error = e;
      }
    }
    throw error;
  }

  async search(queries: string[], video: boolean, grace = GRACE): Promise<{ results: Raw[]; errors: string[]; answered: number }> {
    const results: Raw[] = [];
    const on = this.enabled;
    const awake = on.filter((s) => (this.resting.get(s.id) || 0) < Date.now());
    // everything failed last time (no internet?): try all of them again
    const ask = awake.length ? awake : on;
    const answered = new Set<string>();
    let hurry = () => {};
    const enough = new Promise<void>((resolve) => {
      hurry = () => void setTimeout(resolve, grace);
    });
    const all = Promise.all(
      ask.map(async (s) => {
        const qs = s.latin ? queries.filter((q) => !/[а-яё]/i.test(q)) : queries;
        const runs = await Promise.allSettled(qs.map((q) => this.ask(s, q, video)));
        if (runs.length && runs.every((r) => r.status === 'rejected')) return void this.resting.set(s.id, Date.now() + REST);
        this.resting.delete(s.id);
        answered.add(s.id);
        for (const r of runs) if (r.status === 'fulfilled') results.push(...r.value);
        if (results.length) hurry();
      }),
    );
    await Promise.race([all, enough]);
    // copies: a late answer must not change what was already given
    return { results: [...results], errors: on.filter((s) => !answered.has(s.id)).map((s) => s.name), answered: answered.size };
  }

  /** Ask every enabled source for a free film all of them have: finds dead sites and outdated parsers. */
  async check(): Promise<TrackerSource[]> {
    const on = this.enabled;
    const state = new Map(
      await Promise.all(
        on.map(async (s): Promise<[string, string | undefined]> => {
          try {
            const found = await this.ask(s, 'Sintel', true);
            this.resting.delete(s.id);
            return [s.id, found.length ? undefined : 'отвечает, но ничего не находит'];
          } catch (e) {
            return [s.id, reason(e)];
          }
        }),
      ),
    );
    return this.list().map((x) => (x.enabled ? { ...x, ok: !state.get(x.id), error: state.get(x.id) } : x));
  }
}
