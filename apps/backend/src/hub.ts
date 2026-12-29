import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import {
  Events,
  TV_REQUEST_EVENTS,
  TV_STREAM_EVENTS,
  TV_BROADCAST_EVENTS,
  WEBRTC_EVENTS,
  EMPTY_PLAYER_STATE,
  canPerformEvent,
  isValidEmail,
  normalizeEmail,
  normalizeLinkCode,
  randomCode,
  type Ack,
  type DirectInfo,
  type AccountRole,
  type AdminState,
  type AppsState,
  type YoutubeState,
  type AuthPayload,
  type AuthResult,
  type GuestsUpdatePayload,
  type IdleSettings,
  type LinkInfoResult,
  type LinkKind,
  type LinkStartPayload,
  type LinkStartResult,
  type MediaItem,
  type PlayerState,
  type PresenceInfo,
  type RegistrationMode,
  type SignalMessage,
  type SyncPayload,
  type TorrentInfo,
  type User,
  type PartyState,
} from '@tvbox/shared';
import { PARTY_PER_GUEST } from './party';
import type { BackendConfig } from './config';
import crypto from 'node:crypto';

/** The same ticket format the TV checks (apps/tv-client/electron/core/direct.ts). */
export function signDirectTicket(key: string, t: { u: string; n: string; r: string; h: string; d?: boolean; x: number }): string {
  const body = Buffer.from(JSON.stringify(t)).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', key).update(body).digest('base64url')}`;
}
import type { Account, JsonStore } from './store';
import type { AuthService } from './auth';

const KNOWN_EVENTS = new Set<string>(Object.values(Events));

interface SocketData {
  user?: User;
  isTv: boolean;
  /** The home this socket belongs to (null: a signed-in user without a home yet) */
  homeId: string | null;
  route?: string;
  version?: string;
}

type HubSocket = Socket & { data: SocketData };
type AckFn = (res: unknown) => void;

interface PendingLink {
  move?: boolean;
  code: string;
  kind: LinkKind;
  name: string;
  socketId: string;
  expiresAt: number;
}

/** What the server keeps for one home while its TV is online. */
interface HomeRuntime {
  tv: HubSocket | null;
  player: PlayerState;
  catalog: MediaItem[];
  torrents: TorrentInfo[];
  idle: IdleSettings | null;
  apps: AppsState | null;
  youtube: YoutubeState | null;
  /** Guest jukebox (lives while the server runs; turning the server off ends the party) */
  party: PartyState | null;
  /** The TV has a music server: party guests can search it */
  music: boolean;
  /** Local-first: where the TV listens on its Wi-Fi and the key it checks tickets with */
  direct: { urls: string[]; key: string; loopback?: DirectInfo['loopback'] } | null;
}

/** A home with the guest jukebox on, found by the code from the QR. */
export interface PartyHome {
  homeId: string;
  homeName: string;
  party: PartyState;
  player: PlayerState;
  tvOnline: boolean;
  music: boolean;
}

export interface HubDeps {
  config: BackendConfig;
  store: JsonStore;
  auth: AuthService;
  /** Ack timeout for requests relayed to the TV */
  tvTimeoutMs?: number;
  linkTtlMs?: number;
}

export interface Hub {
  io: Server;
  /** Relay a remote request to the TV of the user's home (permission checks included; used by the REST API too). */
  relayToTv: (user: User, event: string, data: unknown, timeoutMs?: number, route?: string) => Promise<Ack<unknown>>;
  /** Which screen of the user's home a request without a socket means. */
  screenRoute: (user: User, asked?: string) => string | null;
  player: (homeId: string | null | undefined) => PlayerState;
  presence: (homeId: string | null | undefined) => PresenceInfo;
  /** Disconnect every socket of an account (access revoked). */
  kickAccount: (accountId: string, reason: string) => void;
  broadcastAdmin: () => void;
  /** The home whose guest jukebox has this code */
  party: (code: string) => PartyHome | null;
  /** Send a request to a home's TV on behalf of the server itself (the party page; the caller checks what is allowed). */
  relayToHome: (homeId: string, event: string, data: unknown, by: string, timeoutMs?: number) => Promise<Ack<unknown>>;
}

const LINK_TTL_MS = 10 * 60 * 1000;
// Legacy TVs retain their home key. Additional screens have isolated state and socket rooms.
export const routeOf = (home: string, tv = 'main') => tv === 'main' ? home : home + '/' + tv;
const roomOf = (homeId: string) => `h:${homeId}`;

export function createHub(httpServer: HttpServer, deps: HubDeps): Hub {
  const { config, store, auth } = deps;
  const tvTimeoutMs = deps.tvTimeoutMs ?? 20000;
  const linkTtl = deps.linkTtlMs ?? LINK_TTL_MS;

  const io = new Server(httpServer, {
    cors: { origin: true, credentials: true },
    // .torrent files and upload chunks travel through the socket
    maxHttpBufferSize: 8 * 1024 * 1024,
    pingInterval: 15000,
    pingTimeout: 15000,
  });

  const links = new Map<string, PendingLink>();
  const runtimes = new Map<string, HomeRuntime>();
  const runtime = (homeId: string): HomeRuntime => {
    let r = runtimes.get(homeId);
    if (!r) {
      r = { tv: null, player: { ...EMPTY_PLAYER_STATE }, catalog: [], torrents: [], idle: null, apps: null, youtube: null, party: null, music: false, direct: null };
      runtimes.set(homeId, r);
    }
    return r;
  };
  const tvOf = (homeId: string | null | undefined): HubSocket | null => (homeId ? runtimes.get(homeId)?.tv ?? null : null);

  const sockets = (): HubSocket[] => Array.from(io.sockets.sockets.values()) as HubSocket[];
  const reply = (ack: unknown, res: unknown) => {
    if (typeof ack === 'function') (ack as AckFn)(res);
  };

  // ------------------------------------------------------------------ presence / admin views
  const screens = (home: string) => store.televisions(home).map(t => ({
    ...t, online: !!tvOf(routeOf(home, t.id)),
  }));
  /** The screen each account steered last (its phone may keep steering it over plain HTTPS). */
  const lastScreen = new Map<string, string>();
  /** Nobody chose a screen: the one that is on, otherwise the first one. */
  const defaultScreen = (home: string) => {
    const list = screens(home);
    return (list.find(t => t.online) || list[0])?.id;
  };
  /**
   * The screen of a request without a socket (Android background service). Apps before 3.3.10
   * don't say which one they steer: it is the one chosen in the app, not simply the first.
   */
  const screenRoute = (user: User, asked?: string): string | null => {
    if (!user.homeId) return null;
    const home = user.homeId;
    const list = store.televisions(home);
    const last = lastScreen.get(user.id);
    const known = list.find(t => t.id === asked) || list.find(t => routeOf(home, t.id) === last);
    return routeOf(home, known?.id || defaultScreen(home));
  };
  const presence = (homeId: string | null | undefined): PresenceInfo => {
    if (!homeId) return { tvConnected: false, remotes: [] };
    const [home, tvId = 'main'] = homeId.split('/');
    const televisions = screens(home);
    const seen = new Map<string, { name: string; role: User['role'] }>();
    for (const s of sockets()) {
      const u = s.data.user;
      if (!u || s.data.isTv || s.data.route !== homeId) continue;
      seen.set(u.id, { name: u.name, role: u.role });
    }
    const tv = tvOf(homeId);
    return {
      tvId, televisions, tvConnected: !!tv,
      tvName: tv?.data.user?.name || televisions.find(t => t.id === tvId)?.name,
      tvVersion: tv?.data.version,
      remotes: Array.from(seen.values()),
    };
  };
  const broadcastPresence = (homeId: string | null | undefined) => {
    if (!homeId) return;
    const home = homeId.split('/')[0];
    for (const key of new Set([home, ...store.televisions(home).map(t => routeOf(home, t.id))])) {
      io.to(roomOf(key)).emit(Events.PRESENCE, presence(key));
    }
  };

  const memberSummaries = (homeId: string) => {
    const home = store.getHome(homeId);
    if (!home) return [];
    return home.members
      .map((m) => {
        const a = store.getAccount(m.accountId);
        return a ? store.summary(a, m.role) : null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x)
      .sort((a, b) => (a.role === b.role ? a.createdAt - b.createdAt : a.role === 'owner' ? -1 : 1));
  };

  /** What a socket's user may see: their home (if they own it) and the server (if they run it). */
  const adminStateFor = (s: HubSocket): AdminState => {
    const u = s.data.user!;
    const home = store.getHome(s.data.homeId);
    const owner = !!home && store.memberRole(home, u.id) === 'owner';
    const members = home ? memberSummaries(home.id) : [];
    let server: AdminState['server'] = null;
    if (u.admin) {
      const accounts = store.accounts.slice().sort((a, b) => a.createdAt - b.createdAt);
      server = {
        registration: store.registration,
        pending: accounts.filter((a) => store.statusOf(a) === 'pending').map((a) => store.summary(a, 'pending')),
        accounts: accounts
          .filter((a) => store.statusOf(a) === 'active')
          .map((a) => ({ ...store.summary(a, 'guest'), admin: store.isAdmin(a) || undefined, homes: store.homesOf(a.id).map((x) => x.home.name) })),
        homes: store.homes.map((h) => ({
          id: h.id,
          name: h.name,
          owners: h.members.filter((m) => m.role === 'owner').map((m) => store.getAccount(m.accountId)?.name || '?'),
          members: h.members.length,
          tvName: store.televisions(h.id).map(t => t.name).join(', ') || undefined,
          tvOnline: screens(h.id).some(t => t.online),
          createdAt: h.createdAt,
        })),
      };
    }
    return {
      guests: owner && home ? home.invites.map((g) => ({ ...g })) : [],
      accounts: [...(server?.pending || []), ...(owner ? members : [])],
      dictatorMode: !!home?.dictatorMode,
      registrationOpen: store.registration !== 'closed',
      home: owner && home ? { id: home.id, name: home.name, inviteCode: home.inviteCode, inviteUrl: `${config.publicUrl}/join/${home.inviteCode}`, tvName: presence(s.data.route)?.tvName } : null,
      members,
      server,
    };
  };
  const seesAdmin = (s: HubSocket) => !!s.data.user && !s.data.isTv && (s.data.user.role === 'owner' || !!s.data.user.admin);
  /** Owners and server admins get their (individual) admin view. */
  const broadcastAdmin = () => {
    for (const s of sockets()) if (seesAdmin(s)) s.emit(Events.ADMIN, adminStateFor(s));
  };

  const pruneLinks = () => {
    const now = Date.now();
    for (const [code, l] of links) if (l.expiresAt < now) links.delete(code);
  };

  function kick(socket: HubSocket, reason: string) {
    socket.emit(Events.KICKED, { reason });
    setTimeout(() => socket.disconnect(true), 50);
  }

  function kickAccount(accountId: string, reason: string) {
    for (const s of sockets()) if (s.data.user?.id === accountId && !s.data.isTv) kick(s, reason);
  }

  function kickTv(homeId: string, reason: string) {
    const tv = tvOf(homeId);
    if (tv) kick(tv, reason);
  }

  function forgetHome(home: string) {
    for (const key of runtimes.keys()) {
      if (key === home || key.startsWith(home + '/')) {
        kickTv(key, 'unpaired');
        runtimes.delete(key);
      }
    }
  }

  function removeScreen(home: string, id: string, transferring = false) {
    const key = routeOf(home, id);
    if (!transferring) kickTv(key, 'unpaired');
    store.removeTv(home, id);
    runtimes.delete(key);
    for (const s of sockets()) {
      if (!s.data.isTv && s.data.user && s.data.route === key) attachRemote(s);
    }
    broadcastPresence(home);
  }

  // ------------------------------------------------------------------ attaching sockets
  function attachTv(socket: HubSocket, home: string) {
    const homeId = routeOf(home, socket.data.user?.tvId);
    socket.data.route = homeId;
    const rt = runtime(homeId);
    if (rt.tv && rt.tv !== socket) kick(rt.tv, 'replaced');
    rt.tv = socket;
    socket.data.isTv = true;
    socket.data.homeId = home;
    if (home === homeId && socket.data.user?.name) store.setTvName(homeId, socket.data.user.name);
    // the TV shows the party QR again after reconnecting
    socket.emit(Events.PARTY, rt.party);
    if (rt.party) void checkMusic(homeId);
  }

  /** Does the home's TV have a music server (guests can search songs)? */
  async function checkMusic(homeId: string): Promise<void> {
    const res = await relayToHome(homeId, Events.MUSIC_SOURCES, {}, 'TVBox', 8000);
    const rt = runtimes.get(homeId);
    if (rt) rt.music = res.ok && Array.isArray(res.data) && res.data.length > 0;
  }

  function relayToHome(homeId: string, evt: string, data: unknown, by: string, timeoutMs = tvTimeoutMs): Promise<Ack<unknown>> {
    const tv = tvOf(homeId);
    if (!tv) return Promise.resolve({ ok: false, error: 'tv_offline' });
    const meta = { by: { id: 'party', name: by, email: '', role: 'guest' } };
    const body = data && typeof data === 'object' && !Array.isArray(data) ? { ...(data as object), _meta: meta } : { _meta: meta };
    return new Promise((resolve) => {
      tv.timeout(timeoutMs).emit(evt, body, (err: Error | null, res: Ack<unknown>) => {
        resolve(err ? { ok: false, error: 'tv_timeout' } : res && typeof res === 'object' ? res : { ok: true });
      });
    });
  }

  function setParty(homeId: string, on: boolean): PartyState | null {
    const rt = runtime(homeId);
    if (on === !!rt.party) return rt.party;
    if (on) {
      let code = randomCode(6);
      while (Array.from(runtimes.values()).some((r) => r.party?.code === code)) code = randomCode(6);
      rt.party = { code, url: `${config.publicUrl.replace(/\/$/, '')}/party/${code}`, since: Date.now(), perGuest: PARTY_PER_GUEST };
      void checkMusic(homeId);
    } else rt.party = null;
    io.to(roomOf(homeId)).emit(Events.PARTY, rt.party);
    rt.tv?.emit(Events.PARTY, rt.party);
    return rt.party;
  }

  /** (Re)join a remote to its user's current home and send it everything it needs. */
  function attachRemote(socket: HubSocket, preferred?: string) {
    const user = socket.data.user!;
    const prev = socket.data.route;
    const home = user.homeId ?? null;
    const options = home ? store.televisions(home) : [];
    const choice = preferred ?? (home === socket.data.homeId ? prev?.split('/')[1] || 'main' : undefined);
    const selected = options.find(t => t.id === choice)?.id || (home ? defaultScreen(home) : undefined);
    const homeId = home ? routeOf(home, selected) : null;
    socket.data.route = homeId || undefined;
    if (homeId) lastScreen.set(user.id, homeId);
    if (prev && prev !== homeId) socket.leave(roomOf(prev));
    socket.data.homeId = home;
    if (homeId) socket.join(roomOf(homeId));
    const rt = homeId ? runtimes.get(homeId) : undefined;
    const sync: SyncPayload = {
      user,
      presence: presence(homeId),
      player: rt?.player ?? { ...EMPTY_PLAYER_STATE },
      catalog: rt?.catalog ?? [],
      torrents: rt?.torrents ?? [],
      idle: rt?.idle ?? null,
      admin: seesAdmin(socket) ? adminStateFor(socket) : null,
      apps: rt?.apps ?? null,
      youtube: rt?.youtube ?? null,
      party: rt?.party ?? null,
    };
    socket.emit(Events.SYNC, sync);
    if (prev !== homeId) broadcastPresence(prev);
  }

  /**
   * An account's homes or roles changed: every device it uses gets the new state at once
   * (no sign-in again). Removed / unapproved accounts are signed out.
   */
  function refreshAccount(accountId: string, notice?: string) {
    const a = store.getAccount(accountId);
    const homes = new Set<string | null>();
    for (const s of sockets()) {
      if (s.data.isTv || s.data.user?.id !== accountId) continue;
      if (!a || store.statusOf(a) === 'pending') {
        kick(s, 'removed');
        continue;
      }
      homes.add(s.data.homeId);
      s.data.user = auth.userFor(a);
      attachRemote(s);
      homes.add(s.data.homeId);
      if (notice) s.emit(Events.TOAST, { kind: 'info', message: notice });
    }
    for (const h of homes) broadcastPresence(h);
  }

  function refreshHomeMembers(homeId: string, ids: string[], notice?: string) {
    for (const id of ids) refreshAccount(id, notice);
    broadcastPresence(homeId);
  }

  function relayToTv(user: User, evt: string, data: unknown, timeoutMs = tvTimeoutMs, route?: string): Promise<Ack<unknown>> {
    const home = store.getHome(user.homeId);
    if (!home) return Promise.resolve({ ok: false, error: 'no_home' });
    if (!canPerformEvent(user.role, evt, home.dictatorMode)) {
      const err = user.role === 'guest' && home.dictatorMode ? 'dictator_mode' : 'forbidden';
      return Promise.resolve({ ok: false, error: err });
    }
    const tv = tvOf(route || screenRoute(user));
    if (!tv) return Promise.resolve({ ok: false, error: 'tv_offline' });
    const meta = { by: { id: user.id, name: user.name, email: user.email, role: user.role } };
    const body = data && typeof data === 'object' && !Array.isArray(data) ? { ...(data as object), _meta: meta } : { _meta: meta };
    return new Promise((resolve) => {
      tv.timeout(timeoutMs).emit(evt, body, (err: Error | null, res: Ack<unknown>) => {
        resolve(err ? { ok: false, error: 'tv_timeout' } : res && typeof res === 'object' ? res : { ok: true });
      });
    });
  }

  io.on('connection', (raw: Socket) => {
    const socket = raw as HubSocket;
    socket.data = { isTv: false, homeId: null };

    // A newer remote / TV may send events this server doesn't know yet: answer them instead of
    // leaving the sender waiting for a timeout (and tell it to update the server).
    socket.onAny((event: string, ...args: unknown[]) => {
      if (KNOWN_EVENTS.has(event)) return;
      const ack = args[args.length - 1];
      if (typeof ack === 'function') (ack as AckFn)({ ok: false, error: 'server_outdated' });
    });

    /** The account behind this (remote) socket, fresh from the store. */
    const account = (): Account | undefined => (socket.data.user && !socket.data.isTv ? store.getAccount(socket.data.user.id) : undefined);
    /** Re-read the user (role / home may have changed) — every check below works with fresh data. */
    const freshUser = (): User | null => {
      const a = account();
      if (!a) return null;
      socket.data.user = auth.userFor(a);
      return socket.data.user;
    };

    // ------------------------------------------------------------- auth
    socket.on(Events.PING, (_d: unknown, ack?: AckFn) => reply(ack, { ok: true }));

    socket.on(Events.AUTH, async (payload: AuthPayload, ack?: AckFn) => {
      const p = payload && typeof payload === 'object' ? payload : {};
      let result: AuthResult;
      if (socket.data.user) {
        result = { ok: true, user: socket.data.user, isTv: socket.data.isTv };
      } else {
        const invite = typeof p.invite === 'string' ? p.invite : undefined;
        let out;
        if (p.token) out = auth.verifySession(p.token);
        else if (p.idToken) out = await auth.signInWithGoogle(p.idToken, invite);
        else if (p.deviceToken) out = auth.verifyLegacyDeviceToken(p.deviceToken);
        else out = { ok: false as const, error: 'missing_credentials' };

        if (!out.ok) {
          result = { ok: false, error: out.error };
        } else {
          socket.data.user = out.user;
          socket.data.version = typeof p.version === 'string' ? p.version.slice(0, 32) : undefined;
          if (out.isTv) attachTv(socket, out.user.homeId!);
          else attachRemote(socket, p.tvId);
          result = { ok: true, user: out.user, isTv: out.isTv, token: out.token };
        }
      }
      reply(ack, result);
      if (result.ok) {
        broadcastPresence(socket.data.homeId);
        if (socket.data.isTv) broadcastAdmin();
      }
    });

    // ------------------------------------------------------------- linking (QR pairing)
    socket.on(Events.LINK_START, (payload: LinkStartPayload, ack?: AckFn) => {
      pruneLinks();
      if (socket.data.user && (!socket.data.isTv || payload?.kind !== 'tv' || tvOf(socket.data.route) !== socket)) return reply(ack, { ok: false, error: 'forbidden' });
      const kind: LinkKind = payload?.kind === 'tv' ? 'tv' : 'remote';
      const name = String(payload?.name || (kind === 'tv' ? 'Телевизор' : 'Устройство')).slice(0, 60);
      for (const [c, l] of links) if (l.socketId === socket.id) links.delete(c);
      if (links.size > 500) return reply(ack, { ok: false, error: 'busy' } satisfies LinkStartResult);
      let code = randomCode(6);
      while (links.has(code)) code = randomCode(6);
      const expiresAt = Date.now() + linkTtl;
      links.set(code, { code, kind, name: socket.data.user?.name || name, socketId: socket.id, expiresAt,
        move: socket.data.isTv && payload?.move === true });
      reply(ack, { ok: true, code, url: `${config.publicUrl}/link/${code}`, expiresAt } satisfies LinkStartResult);
    });

    socket.on(Events.LINK_INFO, (payload: { code?: string }, ack?: AckFn) => {
      pruneLinks();
      const l = links.get(normalizeLinkCode(payload?.code || ''));
      if (!l) return reply(ack, { ok: false, error: 'expired' } satisfies LinkInfoResult);
      reply(ack, { ok: true, kind: l.kind, name: l.name, ...(io.sockets.sockets.get(l.socketId)?.data.isTv && !l.move ? { existing: true } : {}) } satisfies LinkInfoResult);
    });

    /**
     * The signed-in user confirms a code shown by a device.
     * A TV joins one of the user's own homes (by default the current one, or a new one with
     * {homeId: 'new'}); a user without a home of their own gets a new home for it.
     */
    socket.on(Events.LINK_APPROVE, (payload: { code?: string; homeId?: string; name?: string }, ack?: AckFn) => {
      pruneLinks();
      const user = freshUser();
      if (!user) return reply(ack, { ok: false, error: 'unauthorized' });
      const code = normalizeLinkCode(payload?.code || '');
      const l = links.get(code);
      if (!l) return reply(ack, { ok: false, error: 'expired' });
      const target = io.sockets.sockets.get(l.socketId);
      if (!target) {
        links.delete(code);
        return reply(ack, { ok: false, error: 'device_gone' });
      }
      if (l.kind === 'remote') {
        links.delete(code);
        target.emit(Events.LINK_DONE, { token: auth.issueUserToken(user) });
        return reply(ack, { ok: true });
      }
      if (target.data.user && !target.data.isTv) return reply(ack, { ok: false, error: 'expired' });
      const previous = target.data.isTv ? target.data.homeId as string : undefined;
      const oldId = target.data.user?.tvId || 'main';
      if (previous && tvOf(routeOf(previous, oldId)) !== target) return reply(ack, { ok: false, error: 'expired' });
      if (previous && !l.move) {
        if (!store.memberRole(store.getHome(previous), user.id)) return reply(ack, { ok: false, error: 'not_member' });
        links.delete(code);
        store.updateAccount(user.id, { activeHomeId: previous });
        refreshAccount(user.id);
        attachRemote(socket, oldId);
        broadcastPresence(previous);
        target.emit(Events.LINK_DONE, { selected: true });
        return reply(ack, { ok: true, data: { homeId: previous } });
      }
      const owned = store.homesOf(user.id).filter((x) => x.role === 'owner');
      let homeId: string;
      if (payload?.homeId && payload.homeId !== 'new') {
        // a TV goes only into a home the user owns
        if (!owned.some((x) => x.home.id === payload.homeId)) return reply(ack, { ok: false, error: 'owner_only' });
        homeId = payload.homeId;
      } else if (payload?.homeId === 'new' || !owned.length) {
        homeId = store.createHome(user.id, l.name).id;
      } else {
        homeId = owned.some((x) => x.home.id === user.homeId) ? user.homeId! : owned[0].home.id;
      }
      links.delete(code);
      const base = String(payload?.name || '').trim().slice(0, 40) || l.name;
      const taken = new Set(store.televisions(homeId).filter(t => previous !== homeId || t.id !== oldId).map(t => t.name));
      let name = base;
      for (let i = 2; taken.has(name); i++) name = base + ' ' + i;
      if (previous) removeScreen(previous, oldId, true);
      const tvId = store.addTv(homeId, name);
      store.updateAccount(user.id, { activeHomeId: homeId });
      target.emit(Events.LINK_DONE, { token: auth.issueTvToken(homeId, name, tvId) });
      reply(ack, { ok: true, data: { homeId } });
      refreshAccount(user.id);
      attachRemote(socket, tvId);
      broadcastPresence(homeId);
      broadcastAdmin();
    });

    // ------------------------------------------------------------- local-first: phone ↔ TV over the Wi-Fi
    socket.on(Events.DIRECT_OFFER, (p: { urls?: unknown; key?: unknown; loopback?: DirectInfo['loopback'] } | null) => {
      const homeId = socket.data.route;
      if (!socket.data.isTv || !homeId || tvOf(homeId) !== socket) return;
      const urls = (Array.isArray(p?.urls) ? p.urls : []).map(String).filter((u) => /^https?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+:\d{2,5}$/.test(u)).slice(0, 4);
      const key = typeof p?.key === 'string' && /^[0-9a-f]{32,128}$/.test(p.key) ? p.key : '';
      const local = p?.loopback;
      const loopback = local && Number.isInteger(local.port) && local.port >= 1024 && local.port <= 65535 &&
        typeof local.instance === 'string' && /^[a-f0-9]{48}$/.test(local.instance) ? local : undefined;
      runtime(homeId).direct = (urls.length || loopback) && key ? { urls, key, loopback } : null;
      io.to(roomOf(homeId)).emit(Events.DIRECT_OFFER, {});
    });
    socket.on(Events.DIRECT_TICKET, (_d: unknown, ack?: AckFn) => {
      const user = freshUser();
      const homeId = socket.data.route;
      if (!user || socket.data.isTv || !homeId) return reply(ack, { ok: false, error: 'unauthorized' });
      const d = runtimes.get(homeId)?.direct;
      if (!d) return reply(ack, { ok: false, error: 'no_direct' });
      const exp = Date.now() + 2 * 3600_000;
      const ticket = signDirectTicket(d.key, { u: user.id, n: user.name, r: user.role, h: socket.data.homeId!, d: !!store.getHome(socket.data.homeId)?.dictatorMode, x: exp });
      reply(ack, { ok: true, data: { urls: d.urls, loopback: d.loopback, ticket, exp } satisfies DirectInfo });
    });

    // ------------------------------------------------------------- remote -> TV requests
    for (const evt of TV_REQUEST_EVENTS) {
      socket.on(evt, async (data: unknown, ack?: AckFn) => {
        const user = socket.data.user;
        if (!user || socket.data.isTv) return reply(ack, { ok: false, error: 'unauthorized' } satisfies Ack);
        reply(ack, await relayToTv(user, evt, data, evt === Events.MUSIC_SOURCE_ADD ? 40000 : tvTimeoutMs, socket.data.route));
      });
    }

    // ------------------------------------------------------------- remote -> TV streams (touchpad), no acks
    for (const evt of TV_STREAM_EVENTS) {
      socket.on(evt, (data: unknown) => {
        const user = socket.data.user;
        const tv = tvOf(socket.data.route);
        if (!user || socket.data.isTv || !tv) return;
        if (!canPerformEvent(user.role, evt, !!store.getHome(socket.data.homeId)?.dictatorMode)) return;
        if (!data || typeof data !== 'object') return;
        tv.emit(evt, data);
      });
    }

    // ------------------------------------------------------------- TV -> remotes broadcasts (its own home only)
    for (const evt of TV_BROADCAST_EVENTS) {
      socket.on(evt, (data: unknown) => {
        const homeId = socket.data.route;
        if (!socket.data.isTv || !homeId || tvOf(homeId) !== socket) return;
        const rt = runtime(homeId);
        if (evt === Events.PLAYER_STATE) rt.player = data as PlayerState;
        else if (evt === Events.CATALOG && Array.isArray(data)) rt.catalog = data as MediaItem[];
        else if (evt === Events.TORRENTS && Array.isArray(data)) rt.torrents = data as TorrentInfo[];
        else if (evt === Events.IDLE) rt.idle = data as IdleSettings;
        else if (evt === Events.APPS_STATE) rt.apps = data as AppsState;
        else if (evt === Events.YOUTUBE_STATE) rt.youtube = data as YoutubeState;
        else if (evt === Events.MUSIC_SOURCES_CHANGED && Array.isArray(data)) rt.music = data.length > 0;
        io.to(roomOf(homeId)).emit(evt, data);
      });
    }

    // ------------------------------------------------------------- WebRTC signaling (within a home)
    for (const evt of WEBRTC_EVENTS) {
      socket.on(evt, (msg: SignalMessage) => {
        const user = socket.data.user;
        if (!user || !msg || typeof msg !== 'object') return;
        if (socket.data.isTv) {
          const target = io.sockets.sockets.get(String(msg.to)) as HubSocket | undefined;
          if (target?.data.user && !target.data.isTv && target.data.route === socket.data.route) target.emit(evt, { ...msg, from: 'tv' });
          return;
        }
        if (!canPerformEvent(user.role, evt, !!store.getHome(socket.data.homeId)?.dictatorMode)) {
          socket.emit(Events.ERROR, { code: 'forbidden', message: 'Трансляция запрещена' });
          return;
        }
        const tv = tvOf(socket.data.route);
        if (!tv) {
          socket.emit(Events.ERROR, { code: 'tv_offline', message: 'Телевизор не в сети' });
          return;
        }
        tv.emit(evt, { ...msg, from: socket.id, label: msg.label || user.name });
      });
    }

    // ------------------------------------------------------------- home: owner tools
    /** The owner of the current home (fresh check), or an error answer. */
    const homeOwner = (evt: string, ack?: AckFn): { user: User; homeId: string } | null => {
      const user = freshUser();
      const homeId = user?.homeId;
      if (!user || !homeId || !canPerformEvent(user.role, evt)) {
        reply(ack, { ok: false, error: user && !homeId ? 'no_home' : 'forbidden' });
        return null;
      }
      return { user, homeId };
    };
    const serverAdmin = (ack?: AckFn): User | null => {
      const user = freshUser();
      if (!user?.admin) {
        reply(ack, { ok: false, error: 'forbidden' });
        return null;
      }
      return user;
    };
    const adminOk = (ack?: AckFn) => {
      broadcastAdmin();
      reply(ack, { ok: true, data: adminStateFor(socket) });
    };

    socket.on(Events.ADMIN_GET, (_d: unknown, ack?: AckFn) => {
      const user = freshUser();
      if (!user || !(user.role === 'owner' || user.admin)) return reply(ack, { ok: false, error: 'forbidden' });
      reply(ack, { ok: true, data: adminStateFor(socket) });
    });

    socket.on(Events.GUESTS_UPDATE, (payload: GuestsUpdatePayload, ack?: AckFn) => {
      const me = homeOwner(Events.GUESTS_UPDATE, ack);
      if (!me) return;
      const add = Array.isArray(payload?.add) ? payload.add : [];
      const remove = Array.isArray(payload?.remove) ? payload.remove : [];
      for (const e of add) if (!isValidEmail(e)) return reply(ack, { ok: false, error: 'invalid_email' });
      for (const e of add) {
        store.addInvite(me.homeId, e);
        // someone with that Google account already exists: they are in right away
        const a = store.findByGoogle('', normalizeEmail(e));
        if (a && !store.memberRole(store.getHome(me.homeId), a.id)) {
          if (a.status === 'pending') store.updateAccount(a.id, { status: 'active' });
          store.addMember(me.homeId, a.id, 'guest');
          refreshAccount(a.id);
        }
      }
      for (const e of remove) {
        const gone = store.removeInvite(me.homeId, e);
        refreshHomeMembers(me.homeId, gone, `Вас убрали из дома «${store.getHome(me.homeId)?.name || ''}»`);
      }
      adminOk(ack);
    });

    /**
     * {id, role}: the server admin approves an account waiting for approval; the owner of a
     * home makes a member an owner / a guest ('pending' — removes them from the home).
     */
    socket.on(Events.ACCOUNT_UPDATE, (payload: { id?: string; role?: AccountRole }, ack?: AckFn) => {
      const user = freshUser();
      if (!user) return reply(ack, { ok: false, error: 'forbidden' });
      const id = String(payload?.id || '');
      const role = payload?.role;
      if (!['owner', 'guest', 'pending'].includes(String(role))) return reply(ack, { ok: false, error: 'bad_role' });
      if (id === user.id) return reply(ack, { ok: false, error: 'self' });
      const target = store.getAccount(id);
      if (!target) return reply(ack, { ok: false, error: 'not_found' });
      if (store.statusOf(target) === 'pending') {
        if (!user.admin) return reply(ack, { ok: false, error: 'forbidden' });
        if (role !== 'pending') store.updateAccount(id, { status: 'active' });
        return adminOk(ack);
      }
      const me = homeOwner(Events.ACCOUNT_UPDATE, ack);
      if (!me) return;
      const home = store.getHome(me.homeId)!;
      if (!store.memberRole(home, id)) return reply(ack, { ok: false, error: 'not_found' });
      if (role === 'pending') {
        store.removeMember(me.homeId, id);
        refreshAccount(id, `Вас убрали из дома «${home.name}»`);
      } else {
        store.setMemberRole(me.homeId, id, role as 'owner' | 'guest');
        refreshAccount(id);
      }
      broadcastPresence(me.homeId);
      adminOk(ack);
    });

    socket.on(Events.MEMBER_REMOVE, (payload: { id?: string }, ack?: AckFn) => {
      const me = homeOwner(Events.MEMBER_REMOVE, ack);
      if (!me) return;
      const id = String(payload?.id || '');
      if (id === me.user.id) return reply(ack, { ok: false, error: 'self' });
      const home = store.getHome(me.homeId)!;
      if (!store.removeMember(me.homeId, id)) return reply(ack, { ok: false, error: 'not_found' });
      refreshAccount(id, `Вас убрали из дома «${home.name}»`);
      broadcastPresence(me.homeId);
      adminOk(ack);
    });

    /** Server admin: delete an account everywhere. Owners of a home (older remotes): remove from the home. */
    socket.on(Events.ACCOUNT_DELETE, (payload: { id?: string }, ack?: AckFn) => {
      const user = freshUser();
      if (!user) return reply(ack, { ok: false, error: 'forbidden' });
      const id = String(payload?.id || '');
      if (id === user.id) return reply(ack, { ok: false, error: 'self' });
      if (user.admin) {
        const affected = new Set<string>();
        for (const { home } of store.homesOf(id)) for (const m of home.members) affected.add(m.accountId);
        const { deleted, homesDeleted } = store.deleteAccount(id);
        if (!deleted) return reply(ack, { ok: false, error: 'not_found' });
        kickAccount(id, 'removed');
        for (const h of homesDeleted) {
          forgetHome(h);
        }
        for (const a of affected) if (a !== id) refreshAccount(a);
        return adminOk(ack);
      }
      const me = homeOwner(Events.ACCOUNT_DELETE, ack);
      if (!me) return;
      const home = store.getHome(me.homeId)!;
      if (!store.removeMember(me.homeId, id)) return reply(ack, { ok: false, error: 'not_found' });
      refreshAccount(id, `Вас убрали из дома «${home.name}»`);
      adminOk(ack);
    });

    socket.on(Events.REGISTRATION_SET, (payload: { open?: boolean; mode?: RegistrationMode }, ack?: AckFn) => {
      if (!serverAdmin(ack)) return;
      const modes: RegistrationMode[] = ['open', 'approval', 'closed'];
      const mode = modes.includes(payload?.mode as RegistrationMode) ? (payload!.mode as RegistrationMode) : payload?.open ? 'approval' : 'closed';
      store.setRegistration(mode);
      adminOk(ack);
    });

    socket.on(Events.DICTATOR_MODE, (payload: { enabled?: boolean } | boolean, ack?: AckFn) => {
      const me = homeOwner(Events.DICTATOR_MODE, ack);
      if (!me) return;
      const enabled = typeof payload === 'boolean' ? payload : Boolean(payload?.enabled);
      store.setDictatorMode(me.homeId, enabled);
      broadcastAdmin();
      io.to(roomOf(me.homeId)).emit(Events.TOAST, {
        kind: enabled ? 'warning' : 'info',
        message: enabled ? 'Владелец включил «режим диктатора»: управление гостям недоступно' : 'Режим диктатора выключен',
      });
      reply(ack, { ok: true, data: adminStateFor(socket) });
    });

    socket.on(Events.PARTY_SET, (payload: { on?: boolean } | undefined, ack?: AckFn) => {
      const me = homeOwner(Events.PARTY_SET, ack);
      if (!me) return;
      const on = Boolean(payload?.on);
      const was = !!runtime(socket.data.route!).party;
      const party = setParty(socket.data.route!, on);
      if (on !== was) {
        io.to(roomOf(socket.data.route!)).emit(Events.TOAST, {
          kind: 'info',
          message: on ? 'Гостевой джукбокс включён: QR-код — в углу телевизора' : 'Гостевой джукбокс выключен',
        });
      }
      reply(ack, { ok: true, data: party });
    });

    socket.on(Events.TV_UNPAIR, (_d: unknown, ack?: AckFn) => {
      const me = homeOwner(Events.TV_UNPAIR, ack);
      if (!me) return;
      removeScreen(me.homeId, socket.data.route?.split('/')[1] || 'main');
      reply(ack, { ok: true });
    });

    socket.on(Events.HOME_RENAME, (payload: { name?: string }, ack?: AckFn) => {
      const me = homeOwner(Events.HOME_RENAME, ack);
      if (!me) return;
      if (!store.renameHome(me.homeId, String(payload?.name || ''))) return reply(ack, { ok: false, error: 'bad_name' });
      refreshHomeMembers(me.homeId, store.getHome(me.homeId)!.members.map((m) => m.accountId));
      adminOk(ack);
    });

    socket.on(Events.HOME_INVITE_RESET, (_d: unknown, ack?: AckFn) => {
      const me = homeOwner(Events.HOME_INVITE_RESET, ack);
      if (!me) return;
      store.resetInviteCode(me.homeId);
      adminOk(ack);
    });

    socket.on(Events.HOME_DELETE, (_d: unknown, ack?: AckFn) => {
      const me = homeOwner(Events.HOME_DELETE, ack);
      if (!me) return;
      const home = store.getHome(me.homeId)!;
      const members = home.members.map((m) => m.accountId);
      forgetHome(home.id);
      store.deleteHome(home.id);
      runtimes.delete(home.id);
      for (const id of members) refreshAccount(id, id === me.user.id ? undefined : `Дом «${home.name}» удалён`);
      reply(ack, { ok: true });
      broadcastAdmin();
    });

    // ------------------------------------------------------------- home: any member
    socket.on(Events.TV_SWITCH, (payload: { tvId?: string }, ack?: AckFn) => {
      const user = freshUser();
      if (!user?.homeId || !store.televisions(user.homeId).some(t => t.id === payload?.tvId)) {
        return reply(ack, { ok: false, error: 'not_found' });
      }
      attachRemote(socket, payload.tvId);
      broadcastPresence(user.homeId);
      reply(ack, { ok: true });
    });

    socket.on(Events.HOME_SWITCH, (payload: { homeId?: string }, ack?: AckFn) => {
      const user = freshUser();
      if (!user) return reply(ack, { ok: false, error: 'unauthorized' });
      const home = store.getHome(String(payload?.homeId || ''));
      if (!home || !store.memberRole(home, user.id)) return reply(ack, { ok: false, error: 'not_found' });
      store.updateAccount(user.id, { activeHomeId: home.id });
      reply(ack, { ok: true });
      refreshAccount(user.id);
    });

    socket.on(Events.HOME_JOIN, (payload: { code?: string }, ack?: AckFn) => {
      const user = freshUser();
      if (!user) return reply(ack, { ok: false, error: 'unauthorized' });
      const home = store.findHomeByInvite(String(payload?.code || ''));
      if (!home) return reply(ack, { ok: false, error: 'invite_invalid' });
      const was = store.memberRole(home, user.id);
      store.addMember(home.id, user.id, 'guest');
      store.updateAccount(user.id, { activeHomeId: home.id });
      reply(ack, { ok: true, data: { homeId: home.id, name: home.name } });
      refreshAccount(user.id);
      if (!was) {
        io.to(roomOf(home.id)).emit(Events.TOAST, { kind: 'info', message: `${user.name} теперь в доме «${home.name}»` });
        broadcastAdmin();
      }
    });

    socket.on(Events.HOME_LEAVE, (payload: { homeId?: string }, ack?: AckFn) => {
      const user = freshUser();
      if (!user) return reply(ack, { ok: false, error: 'unauthorized' });
      const home = store.getHome(String(payload?.homeId || user.homeId || ''));
      const role = store.memberRole(home, user.id);
      if (!home || !role) return reply(ack, { ok: false, error: 'not_found' });
      if (role === 'owner' && store.ownerCount(home) <= 1) return reply(ack, { ok: false, error: 'last_owner' });
      store.removeMember(home.id, user.id);
      reply(ack, { ok: true });
      refreshAccount(user.id);
      broadcastPresence(home.id);
      broadcastAdmin();
    });

    // ------------------------------------------------------------- disconnect
    socket.on('disconnect', () => {
      for (const [c, l] of links) if (l.socketId === socket.id) links.delete(c);
      const homeId = socket.data.route;
      if (homeId && socket.data.isTv && tvOf(homeId) === socket) {
        const rt = runtime(homeId);
        rt.tv = null;
        rt.direct = null;
        rt.player = { ...EMPTY_PLAYER_STATE, updatedAt: Date.now() };
        io.to(roomOf(homeId)).emit(Events.PLAYER_STATE, rt.player);
        broadcastAdmin();
      }
      if (socket.data.user) broadcastPresence(homeId);
    });
  });

  return {
    io,
    relayToTv,
    screenRoute,
    player: (homeId) => (homeId ? runtimes.get(homeId)?.player : undefined) ?? { ...EMPTY_PLAYER_STATE },
    presence,
    kickAccount,
    broadcastAdmin,
    relayToHome,
    party: (code) => {
      const c = normalizeLinkCode(code);
      if (c.length < 6) return null;
      for (const [homeId, rt] of runtimes) {
        if (rt.party?.code !== c) continue;
        const home = store.getHome(homeId.split('/')[0]);
        if (!home) return null;
        return { homeId, homeName: home.name, party: rt.party, player: rt.player, tvOnline: !!rt.tv, music: rt.music };
      }
      return null;
    },
  };
}
