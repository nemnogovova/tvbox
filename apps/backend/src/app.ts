import { routeOf } from './hub';
import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import express, { type Express, type Request, type Response } from 'express';
import { PARTY_ADD_WINDOW_MS, PARTY_QUEUE_MAX, Throttle, cleanGuestName, guestQueued, partyInfo, partyRequest } from './party';
import { Events, PROTOCOL_VERSION, type ControlCommand, type ReleaseInfo, type ReleasePlatform, type ReleasesManifest, type User, type InviteInfo, type YtVideo } from '@tvbox/shared';
import type { BackendConfig } from './config';
import type { AuthService } from './auth';
import type { Hub } from './hub';
import type { JsonStore } from './store';
import { turnCredentials } from './tokens';
import { TwitchApi } from './twitch';
import { YoutubeApi } from './youtube';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export function iceServersFor(config: BackendConfig, userKey: string): IceServer[] {
  const servers: IceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (config.turnSecret && config.turnHost) {
    const cred = turnCredentials(config.turnSecret, userKey);
    servers.push({ urls: `stun:${config.turnHost}:3478` });
    servers.push({
      urls: [`turn:${config.turnHost}:3478?transport=udp`, `turn:${config.turnHost}:3478?transport=tcp`],
      ...cred,
    });
  }
  return servers;
}

function bearer(req: Request): string {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

/** Very small in-memory rate limiter for login / registration. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) {
      hits.set(key, { n: 1, reset: now + windowMs });
      if (hits.size > 5000) hits.clear();
      return true;
    }
    h.n++;
    return h.n <= max;
  };
}

const PLATFORMS: ReleasePlatform[] = ['windows', 'android'];

export function createApp(config: BackendConfig, auth: AuthService, store: JsonStore, getHub: () => Hub | null, opts: { fetch?: typeof fetch } = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // The Android app (https://localhost in a WebView) and the TV client call the API cross-origin.
  // Auth uses bearer tokens (no cookies), so a wildcard origin is safe.
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const json = express.json({ limit: '64kb' });
  const authLimit = limiter(12, 5 * 60 * 1000);

  const inviteOf = (req: Request): string | undefined => (typeof req.body?.invite === 'string' ? req.body.invite : undefined);

  const requireUser = (req: Request, res: Response): User | null => {
    const out = auth.verifySession(bearer(req));
    if (!out.ok || out.isTv) {
      res.status(401).json({ ok: false, error: out.ok ? 'not_a_user' : out.error });
      return null;
    }
    return out.user;
  };

  // ------------------------------------------------------------------ info
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'tvbox-backend', version: 3, ts: Date.now() });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      googleClientId: config.googleClientId,
      oauthConfigured: Boolean(config.googleClientId),
      passwordAuth: true,
      registration: store.registration,
      publicUrl: config.publicUrl,
      turn: Boolean(config.turnSecret && config.turnHost),
      protocol: PROTOCOL_VERSION,
    });
  });

  // ------------------------------------------------------------------ auth
  app.post('/api/auth/google', json, async (req, res) => {
    const credential = String(req.body?.credential || '');
    if (!credential) return res.status(400).json({ ok: false, error: 'missing_credential' });
    const out = await auth.signInWithGoogle(credential, inviteOf(req));
    // a new account may be waiting for approval: owners see the request right away
    getHub()?.broadcastAdmin();
    if (!out.ok) return res.status(out.error === 'invalid_google_token' ? 401 : 403).json(out);
    return res.json({ ok: true, token: out.token, user: out.user });
  });

  app.post('/api/auth/register', json, (req, res) => {
    if (!authLimit(`r:${req.ip}`)) return res.status(429).json({ ok: false, error: 'too_many_attempts' });
    const out = auth.register(String(req.body?.username || ''), String(req.body?.password || ''), req.body?.name ? String(req.body.name) : undefined, inviteOf(req));
    if (out.ok || out.pending) getHub()?.broadcastAdmin();
    if (!out.ok) return res.status(out.error === 'pending_approval' ? 202 : 400).json(out);
    return res.json({ ok: true, token: out.token, user: out.user });
  });

  app.post('/api/auth/login', json, (req, res) => {
    if (!authLimit(`l:${req.ip}`)) return res.status(429).json({ ok: false, error: 'too_many_attempts' });
    const out = auth.login(String(req.body?.username || ''), String(req.body?.password || ''), inviteOf(req));
    if (!out.ok) return res.status(out.error === 'pending_approval' ? 403 : 401).json(out);
    return res.json({ ok: true, token: out.token, user: out.user });
  });

  /** What an invitation link leads to (shown before signing in). */
  app.get('/api/invite/:code', (req, res) => {
    if (!authLimit(`i:${req.ip}`)) return res.status(429).json({ ok: false, error: 'too_many_attempts' });
    const home = store.findHomeByInvite(req.params.code);
    if (!home) return res.status(404).json({ ok: false, error: 'invite_invalid' });
    const owner = home.members.find((m) => m.role === 'owner');
    const data: InviteInfo = { homeName: home.name, ownerName: (owner && store.getAccount(owner.accountId)?.name) || '' };
    res.json({ ok: true, data });
  });

  app.get('/api/auth/me', (req, res) => {
    const out = auth.verifySession(bearer(req));
    if (!out.ok) return res.status(401).json(out);
    return res.json({ ok: true, user: out.user, isTv: out.isTv });
  });

  // ------------------------------------------------------------------ own account
  app.get('/api/account', (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    res.json({ ok: true, data: auth.accountInfo(user.id) });
  });

  app.post('/api/account/password', json, (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    if (!authLimit(`p:${user.id}`)) return res.status(429).json({ ok: false, error: 'too_many_attempts' });
    const out = auth.setPassword(user.id, req.body?.username, String(req.body?.password || ''), req.body?.currentPassword);
    res.status(out.ok ? 200 : 400).json({ ...out, data: auth.accountInfo(user.id) });
  });

  app.post('/api/account/google', json, async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const out = await auth.linkGoogle(user.id, String(req.body?.credential || ''));
    res.status(out.ok ? 200 : 400).json({ ...out, data: auth.accountInfo(user.id) });
  });

  app.delete('/api/account/google', (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const out = auth.unlinkGoogle(user.id);
    res.status(out.ok ? 200 : 400).json({ ...out, data: auth.accountInfo(user.id) });
  });

  // ------------------------------------------------------------------ media / control (Android background service)
  app.get('/api/player', (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const hub = getHub();
    const screen = req.get('X-TVBox-Screen') || 'main';
    const key = user.homeId && routeOf(user.homeId, screen);
    res.json({ ok: true, data: hub?.player(key), presence: hub?.presence(key) });
  });

  app.post('/api/control', json, async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const hub = getHub();
    if (!hub) return res.status(503).json({ ok: false, error: 'starting' });
    const cmd = req.body as ControlCommand;
    if (!cmd || typeof cmd.type !== 'string') return res.status(400).json({ ok: false, error: 'bad_command' });
    res.json(await hub.relayToTv({ ...user, tvId: req.get('X-TVBox-Screen') }, Events.CONTROL, cmd));
  });

  // ------------------------------------------------------------------ guest jukebox (no account)
  /** a guest picks a few songs in a row from the search, then waits: 3 at once, then a pause */
  const partyAdd = limiter(3, PARTY_ADD_WINDOW_MS);
  const partySearch = new Throttle(600);
  /** the whole party: a burst of guests can't flood the TV */
  const partyBurst = limiter(30, 60 * 1000);
  const partyLookup = limiter(120, 60 * 1000);
  const guestKey = (req: Request) => String(req.body?.guest || req.query.guest || '').replace(/[^\w-]/g, '').slice(0, 40) || String(req.ip);

  const findParty = (req: Request, res: Response) => {
    if (!partyLookup(`p:${req.ip}`)) {
      res.status(429).json({ ok: false, error: 'too_many_attempts' });
      return null;
    }
    const p = getHub()?.party(String(req.params.code || ''));
    if (!p) res.status(404).json({ ok: false, error: 'party_closed' });
    return p || null;
  };

  app.get('/api/party/:code', (req, res) => {
    const p = findParty(req, res);
    if (!p) return;
    res.json({ ok: true, data: partyInfo(p.homeName, p.tvOnline, p.player, p.music) });
  });

  app.get('/api/party/:code/search', async (req, res) => {
    const p = findParty(req, res);
    if (!p) return;
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q.length < 2) return res.json({ ok: true, data: [] });
    if (partySearch.hit(`${p.party.code}:${guestKey(req)}`)) return res.status(429).json({ ok: false, error: 'too_fast' });
    const r = await getHub()!.relayToHome(p.homeId, Events.MUSIC_SEARCH, { query: q }, 'Гость', 12000);
    if (!r.ok) return res.json({ ok: false, error: r.error || 'search_failed' });
    const tracks = ((r.data as { tracks?: unknown[] } | undefined)?.tracks || []).slice(0, 30);
    res.json({ ok: true, data: tracks });
  });

  app.post('/api/party/:code/add', json, async (req, res) => {
    const p = findParty(req, res);
    if (!p) return;
    if (!p.tvOnline) return res.status(409).json({ ok: false, error: 'tv_offline' });
    const parsed = partyRequest(req.body);
    if (!parsed.ok) return res.status(400).json(parsed);
    const by = cleanGuestName(req.body?.name);
    if (p.player.queue.length >= PARTY_QUEUE_MAX) return res.status(409).json({ ok: false, error: 'queue_full' });
    if (guestQueued(p.player, by) >= p.party.perGuest) return res.status(409).json({ ok: false, error: 'guest_limit' });
    if (!partyAdd(`${p.party.code}:${guestKey(req)}`)) return res.status(429).json({ ok: false, error: 'too_fast' });
    if (!partyBurst(`party:${p.party.code}`)) return res.status(429).json({ ok: false, error: 'too_fast' });
    const r = await getHub()!.relayToHome(p.homeId, Events.CONTROL, { type: 'QUEUE_ADD', request: parsed.request, by } satisfies ControlCommand, by);
    res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true } : { ok: false, error: r.error || 'tv_error' });
  });

  app.get('/api/ice', (req, res) => {
    const out = auth.verifySession(bearer(req));
    if (!out.ok) return res.status(401).json(out);
    return res.json({ ok: true, iceServers: iceServersFor(config, out.user.id) });
  });

  // ------------------------------------------------------------------ Twitch (official Helix API)
  const twitch = new TwitchApi(
    () =>
      config.twitchClientId && config.twitchClientSecret
        ? { clientId: config.twitchClientId, clientSecret: config.twitchClientSecret }
        : store.twitchKeys,
    opts.fetch ?? fetch,
  );
  const signedIn = (req: Request, res: Response) => {
    const out = auth.verifySession(bearer(req));
    if (!out.ok || out.isTv) {
      res.status(401).json({ ok: false, error: out.ok ? 'forbidden' : out.error });
      return null;
    }
    return out.user;
  };
  const twitchCall = async (res: Response, fn: () => Promise<unknown>) => {
    try {
      res.json({ ok: true, data: await fn() });
    } catch (e) {
      const msg = (e as Error).message || 'twitch_failed';
      res.status(msg === 'twitch_not_configured' ? 404 : 502).json({ ok: false, error: msg });
    }
  };
  app.get('/api/twitch/status', (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const acc = store.getAccount(user.id);
    res.json({ ok: true, data: { configured: twitch.configured, fromEnv: !!(config.twitchClientId && config.twitchClientSecret), canSetKeys: !!acc && store.isAdmin(acc) } });
  });
  app.get('/api/twitch/search', (req, res) => {
    if (!signedIn(req, res)) return;
    void twitchCall(res, () => twitch.search(String(req.query.q || '')));
  });
  app.get('/api/twitch/top', (req, res) => {
    if (!signedIn(req, res)) return;
    void twitchCall(res, () => twitch.top(String(req.query.lang || '') || undefined));
  });
  app.get('/api/twitch/category', (req, res) => {
    if (!signedIn(req, res)) return;
    void twitchCall(res, () => twitch.category(String(req.query.id || ''), String(req.query.lang || '') || undefined));
  });
  app.get('/api/twitch/live', (req, res) => {
    if (!signedIn(req, res)) return;
    void twitchCall(res, () => twitch.live(String(req.query.logins || '').split(',')));
  });
  // the server admin connects the server's own Twitch application from the remote
  app.post('/api/twitch/keys', json, async (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const acc = store.getAccount(user.id);
    if (!acc || !store.isAdmin(acc)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const clientId = String(req.body?.clientId || '').trim();
    const clientSecret = String(req.body?.clientSecret || '').trim();
    if (!clientId && !clientSecret) {
      store.setTwitchKeys(null);
      twitch.forget();
      return res.json({ ok: true });
    }
    if (!/^[a-z0-9]{20,40}$/i.test(clientId) || !/^[a-z0-9]{20,40}$/i.test(clientSecret)) return res.status(400).json({ ok: false, error: 'twitch_bad_keys' });
    if (!(await twitch.verify({ clientId, clientSecret }))) return res.status(400).json({ ok: false, error: 'twitch_bad_keys' });
    store.setTwitchKeys({ clientId, clientSecret });
    twitch.forget();
    return res.json({ ok: true });
  });

  // ------------------------------------------------------------------ YouTube (official Data API, per account)
  const youtubeKeys = () =>
    config.youtubeClientId && config.youtubeClientSecret
      ? { clientId: config.youtubeClientId, clientSecret: config.youtubeClientSecret }
      : store.youtubeKeys;
  const escHtml = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const youtubeRedirect = () => `${config.publicUrl}/api/youtube/callback`;
  const youtube = new YoutubeApi(
    youtubeKeys,
    { get: (id) => store.youtubeToken(id), set: (id, t) => store.setYoutubeToken(id, t) },
    config.sessionSecret,
    youtubeRedirect,
    opts.fetch ?? fetch,
  );
  const ytCall = async (res: Response, fn: () => Promise<unknown>) => {
    try {
      res.json({ ok: true, data: await fn() });
    } catch (e) {
      const msg = (e as Error).message || 'youtube_failed';
      res.status(msg === 'youtube_not_configured' || msg === 'youtube_not_connected' || msg === 'youtube_reconnect' ? 409 : msg === 'not_found' ? 404 : 502).json({ ok: false, error: msg });
    }
  };
  app.get('/api/youtube/status', (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const acc = store.getAccount(user.id);
    const t = youtube.connected(user.id);
    res.json({
      ok: true,
      data: { configured: youtube.configured, connected: !!t, channel: t ? { title: t.channelTitle, avatar: t.avatar } : undefined, canSetKeys: !!acc && store.isAdmin(acc), redirectUri: youtubeRedirect() },
    });
  });
  // the phone opens this address: Google asks the person, then comes back to /callback
  app.get('/api/youtube/connect', (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    try {
      res.json({ ok: true, data: { url: youtube.authUrl(user.id) } });
    } catch (e) {
      res.status(409).json({ ok: false, error: (e as Error).message });
    }
  });
  app.get('/api/youtube/callback', async (req, res) => {
    const page = (title: string, text: string, ok: boolean) =>
      res
        .status(ok ? 200 : 400)
        .type('html')
        .send(
          `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TVBox</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0c10;color:#e8eaf0;font:16px system-ui,sans-serif;text-align:center"><div style="max-width:22rem;padding:2rem"><div style="font-size:3rem">${ok ? '✓' : '×'}</div><h1 style="font-size:1.4rem">${title}</h1><p style="color:#9aa0ad;line-height:1.5">${text}</p>${ok ? '<a href="/" style="display:inline-block;margin-top:.5rem;padding:.8rem 1.4rem;border-radius:1rem;background:#ff8a3d;color:#0b0c10;font-weight:700;text-decoration:none">Открыть TVBox</a>' : ''}</div></body></html>`,
        );
    const accountId = youtube.readState(String(req.query.state || ''));
    if (!accountId) return page('Ссылка устарела', 'Вернитесь в TVBox и нажмите «Подключить YouTube» ещё раз.', false);
    if (req.query.error) return page('YouTube не подключён', 'Доступ не разрешён. Можно попробовать снова из TVBox.', false);
    try {
      const t = await youtube.finish(String(req.query.code || ''), accountId);
      return page('YouTube подключён', `${t.channelTitle ? `Аккаунт «${escHtml(t.channelTitle)}». ` : ''}Вернитесь в приложение TVBox — подписки и плейлисты уже там. Эту вкладку можно закрыть.`, true);
    } catch (e) {
      const m = (e as Error).message;
      return page('Не получилось', m === 'youtube_bad_keys' ? 'Сервер отклонил ключи Google — проверьте Client ID и Client Secret.' : m === 'youtube_no_refresh' ? 'Google не выдал постоянный доступ — попробуйте подключить ещё раз.' : 'Google не ответил как нужно. Попробуйте ещё раз.', false);
    }
  });
  app.post('/api/youtube/disconnect', (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    youtube.disconnect(user.id);
    res.json({ ok: true });
  });
  app.post('/api/youtube/keys', json, (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const acc = store.getAccount(user.id);
    if (!acc || !store.isAdmin(acc)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const clientId = String(req.body?.clientId || '').trim();
    const clientSecret = String(req.body?.clientSecret || '').trim();
    if (!clientId && !clientSecret) {
      store.setYoutubeKeys(null);
      return res.json({ ok: true });
    }
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId) || !/^[\w-]{20,64}$/.test(clientSecret)) return res.status(400).json({ ok: false, error: 'youtube_bad_keys' });
    store.setYoutubeKeys({ clientId, clientSecret });
    return res.json({ ok: true });
  });
  const ytGet = (path: string, fn: (userId: string, q: Record<string, string>) => Promise<unknown>) =>
    app.get(`/api/youtube/${path}`, (req, res) => {
      const user = signedIn(req, res);
      if (!user) return;
      void ytCall(res, () => fn(user.id, req.query as Record<string, string>));
    });
  ytGet('feed', (u) => youtube.feed(u));
  ytGet('subscriptions', (u) => youtube.subscriptions(u));
  ytGet('playlists', (u) => youtube.playlists(u));
  ytGet('playlist', (u, q) => youtube.playlist(u, String(q.id || ''), q.page ? String(q.page) : undefined));
  ytGet('channel', (u, q) => youtube.channel(u, String(q.id || '')));
  ytGet('search', (u, q) => youtube.search(u, String(q.q || '')));
  ytGet('popular', (u, q) => youtube.popular(u, String(q.region || '').toUpperCase()));
  ytGet('video', (u, q) => youtube.video(u, String(q.id || '')));
  ytGet('comments', (u, q) => youtube.comments(u, String(q.id || ''), q.page ? String(q.page) : undefined));
  // ------------------------------------------------------------------ the TV's home screen
  // What is new for this home: the newest videos of a member's YouTube subscriptions (the owner's
  // first) and which of the Twitch channels watched on this TV are live. Asked by the TV itself.
  const tvHomeCache = new Map<string, { at: number; youtube: YtVideo[] }>();
  app.get('/api/tv/home', async (req, res) => {
    const out = auth.verifySession(bearer(req));
    if (!out.ok || !out.isTv || !out.user.homeId) return res.status(401).json({ ok: false, error: out.ok ? 'forbidden' : out.error });
    const home = store.getHome(out.user.homeId);
    if (!home) return res.status(404).json({ ok: false, error: 'no_home' });
    let youtubeList: YtVideo[] = [];
    const cached = tvHomeCache.get(home.id);
    if (cached && Date.now() - cached.at < 30 * 60_000) youtubeList = cached.youtube;
    else if (youtube.configured) {
      const members = [...home.members].sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1));
      const who = members.find((m) => youtube.connected(m.accountId));
      if (who) youtubeList = await youtube.feed(who.accountId).catch(() => cached?.youtube || []);
      tvHomeCache.set(home.id, { at: Date.now(), youtube: youtubeList });
    }
    const logins = String(req.query.twitch || '').split(',').filter(Boolean).slice(0, 30);
    const twitchList = twitch.configured && logins.length ? await twitch.live(logins).catch(() => []) : [];
    res.json({ ok: true, data: { youtube: youtubeList.slice(0, 12), twitch: twitchList.filter((c) => c.live) } });
  });

  app.post('/api/youtube/rate', json, (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const rating = String(req.body?.rating || '');
    if (!['like', 'dislike', 'none'].includes(rating)) return res.status(400).json({ ok: false, error: 'bad_rating' });
    void ytCall(res, () => youtube.rate(user.id, String(req.body?.id || ''), rating as 'like' | 'dislike' | 'none'));
  });

  // ------------------------------------------------------------------ releases (app downloads + updates)
  const releasesDir = path.join(config.dataDir, 'releases');
  const manifestFile = path.join(releasesDir, 'latest.json');
  const readManifest = (): ReleasesManifest => {
    try {
      return JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) as ReleasesManifest;
    } catch {
      return {};
    }
  };

  app.get('/api/releases', (_req, res) => {
    res.json({ ok: true, data: readManifest() });
  });

  app.post('/api/releases/:platform', async (req, res) => {
    const platform = req.params.platform as ReleasePlatform;
    if (!PLATFORMS.includes(platform)) return res.status(400).json({ ok: false, error: 'bad_platform' });
    const token = bearer(req);
    const owner = auth.verifySession(token);
    const allowed = (config.releaseToken && token === config.releaseToken) || (owner.ok && !!owner.user.admin);
    if (!allowed) return res.status(401).json({ ok: false, error: 'unauthorized' });
    const version = String(req.query.version || '').trim();
    const file = path.basename(String(req.query.file || '')).replace(/[^\w.\-]+/g, '_');
    if (!/^\d+\.\d+\.\d+/.test(version) || !file) return res.status(400).json({ ok: false, error: 'bad_meta' });
    const dir = path.join(releasesDir, platform);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${file}.uploading`);
    try {
      await pipeline(req, fs.createWriteStream(tmp));
      const size = fs.statSync(tmp).size;
      if (size < 1024) throw new Error('too small');
      fs.renameSync(tmp, path.join(dir, file));
      const manifest = readManifest();
      const info: ReleaseInfo = { version, file, size, url: `/downloads/${platform}/${encodeURIComponent(file)}`, publishedAt: Date.now() };
      manifest[platform] = info;
      fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
      // keep only the current build
      for (const f of fs.readdirSync(dir)) if (f !== file && !f.startsWith('.')) fs.rmSync(path.join(dir, f), { force: true });
      res.json({ ok: true, data: info });
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      res.status(500).json({ ok: false, error: (e as Error).message });
    }
  });

  app.get('/download/:platform', (req, res) => {
    const info = readManifest()[req.params.platform as ReleasePlatform];
    if (!info) return res.status(404).type('text/plain').send('Сборка ещё не опубликована');
    res.redirect(302, info.url);
  });

  app.use(
    '/downloads',
    express.static(releasesDir, {
      index: false,
      dotfiles: 'ignore',
      setHeaders: (res, filePath) => {
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
        res.setHeader('Cache-Control', 'no-cache');
        if (filePath.endsWith('.apk')) res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      },
    }),
  );

  app.use('/api', (_req, res) => res.status(404).json({ ok: false, error: 'not_found' }));

  // ------------------------------------------------------------------ remote web app
  const staticDir = config.staticDir;
  const indexFile = path.join(staticDir, 'index.html');
  app.use(
    express.static(staticDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  // SPA fallback (also serves /link/:code pairing pages)
  app.get('*', (_req, res) => {
    if (!fs.existsSync(indexFile)) {
      res.status(503).type('text/plain').send('Remote client is not built yet');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });

  return app;
}
