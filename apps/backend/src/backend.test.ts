import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { Events, type AdminState, type AuthResult, type LinkStartResult, type PlayerState, type SyncPayload } from '@tvbox/shared';
import { createServer, type TvboxServer } from './index';
import { JsonStore } from './store';
import { signToken, verifyToken, turnCredentials } from './tokens';
import type { GoogleVerifier } from './auth';

const OWNER = 'nemnogovova@gmail.com';
const GUEST = 'guest@example.com';

const verifyGoogle: GoogleVerifier = async (t) => {
  if (t === 'g-owner') return { sub: 'o1', email: OWNER, name: 'Owner' };
  if (t === 'g-guest') return { sub: 'g1', email: GUEST, name: 'Guest' };
  if (t === 'g-stranger') return { sub: 's1', email: 'stranger@example.com', name: 'Stranger' };
  return null;
};

let dir: string;
let srv: TvboxServer;
let port: number;
const clients: ClientSocket[] = [];

function env(): NodeJS.ProcessEnv {
  return {
    OWNER_EMAIL: OWNER,
    GOOGLE_CLIENT_ID: 'test-client',
    SESSION_SECRET: 'x'.repeat(64),
    DEVICE_TOKEN: 'legacy-device',
    DATA_DIR: dir,
    STATIC_DIR: path.join(dir, 'static'),
    PUBLIC_URL: 'https://tv.example.com',
    TURN_SECRET: 'turnsecret',
    TURN_HOST: 'tv.example.com',
    RELEASE_TOKEN: 'rel-token',
  };
}

let homeId: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-be-'));
  srv = createServer(env(), { verifyGoogle, tvTimeoutMs: 500 });
  // the owner's home, the guest is invited by Google e-mail
  const owner = srv.store.createAccount({ name: 'Owner', google: { sub: 'o1', email: OWNER }, status: 'active' });
  homeId = srv.store.createHome(owner.id, 'Дом').id;
  srv.store.addInvite(homeId, GUEST);
  port = await srv.listen(0);
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function connect(): ClientSocket {
  const c = ioc(`http://localhost:${port}`, { forceNew: true, transports: ['websocket'] });
  clients.push(c);
  return c;
}

function emitAck<T>(s: ClientSocket, evt: string, data?: unknown): Promise<T> {
  return new Promise((resolve) => s.emit(evt, data, (res: T) => resolve(res)));
}

function next<T>(s: ClientSocket, evt: string): Promise<T> {
  return new Promise((resolve) => s.once(evt, resolve));
}

async function remote(idToken: string): Promise<{ s: ClientSocket; res: AuthResult; sync: SyncPayload }> {
  const s = connect();
  const syncP = next<SyncPayload>(s, Events.SYNC);
  const res = await emitAck<AuthResult>(s, Events.AUTH, { idToken });
  const sync = res.ok ? await syncP : (undefined as unknown as SyncPayload);
  return { s, res, sync };
}

async function remoteToken(token: string): Promise<{ s: ClientSocket; res: AuthResult; sync: SyncPayload }> {
  const s = connect();
  const syncP = next<SyncPayload>(s, Events.SYNC);
  const res = await emitAck<AuthResult>(s, Events.AUTH, { token });
  const sync = res.ok ? await syncP : (undefined as unknown as SyncPayload);
  return { s, res, sync };
}

async function pairedTv(by: ClientSocket | string = 'g-owner', extra: Record<string, unknown> = {}): Promise<ClientSocket> {
  const tv = connect();
  const start = await emitAck<LinkStartResult>(tv, Events.LINK_START, { kind: 'tv', name: 'Living room' });
  const done = next<{ token: string }>(tv, Events.LINK_DONE);
  const owner = typeof by === 'string' ? (await remote(by)).s : by;
  const approve = await emitAck<{ ok: boolean }>(owner, Events.LINK_APPROVE, { code: start.code, ...extra });
  expect(approve.ok).toBe(true);
  const { token } = await done;
  const res = await emitAck<AuthResult>(tv, Events.AUTH, { token });
  expect(res.ok).toBe(true);
  expect(res.isTv).toBe(true);
  return tv;
}

describe('tokens', () => {
  it('signs and verifies, rejects tampering', () => {
    const t = signToken({ k: 'tv', v: 1, name: 'TV', iat: Date.now() }, 'secret');
    expect(verifyToken(t, 'secret')).toMatchObject({ k: 'tv', v: 1 });
    expect(verifyToken(t, 'other')).toBeNull();
    expect(verifyToken(t.replace(/^./, 'A'), 'secret')).toBeNull();
    expect(verifyToken('garbage', 'secret')).toBeNull();
  });

  it('rejects expired tokens', () => {
    const t = signToken({ k: 'tv', v: 1, name: 'TV', iat: Date.now() - 1000 }, 's');
    expect(verifyToken(t, 's', 10)).toBeNull();
  });

  it('builds TURN credentials', () => {
    const c = turnCredentials('s', 'a@b.c');
    expect(c.username).toMatch(/^\d+:a@b\.c$/);
    expect(c.credential.length).toBeGreaterThan(10);
  });
});

describe('JsonStore', () => {
  it('homes: members, invites, flags persist', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-store-'));
    const a = new JsonStore(d);
    const acc = a.createAccount({ name: 'A', status: 'active' });
    const h = a.createHome(acc.id, 'Дача');
    a.addInvite(h.id, 'Alice@Example.com');
    a.addInvite(h.id, 'alice@example.com ');
    a.setDictatorMode(h.id, true);
    const v = a.bumpTvTokenVersion(h.id);
    const b = new JsonStore(d);
    const h2 = b.getHome(h.id)!;
    expect(h2.invites).toHaveLength(1);
    expect(b.homesInvitingEmail('ALICE@example.com').map((x) => x.id)).toEqual([h.id]);
    expect(h2.dictatorMode).toBe(true);
    expect(h2.tvTokenVersion).toBe(v);
    expect(b.memberRole(h2, acc.id)).toBe('owner');
    expect(b.findHomeByInvite(h2.inviteCode.toLowerCase())?.id).toBe(h.id);
    b.removeInvite(h.id, 'alice@example.com');
    expect(b.homesInvitingEmail('alice@example.com')).toHaveLength(0);
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('migrates a single-TV store (TVBox ≤ 3.1) into one home', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-mig-'));
    fs.writeFileSync(
      path.join(d, 'store.json'),
      JSON.stringify({
        guests: [{ email: 'zhenya@gmail.com', addedAt: 1 }],
        accounts: [
          { id: 'u_owner', name: 'Владимир', google: { sub: 'o1', email: OWNER }, role: 'owner', createdAt: 1 },
          { id: 'u_co', name: 'Со-владелец', username: 'co', role: 'owner', createdAt: 2 },
          { id: 'u_zh', name: 'Женя', google: { sub: 'z1', email: 'zhenya@gmail.com' }, role: 'pending', createdAt: 3 },
          { id: 'u_g', name: 'Гость', username: 'guest', role: 'guest', createdAt: 4 },
          { id: 'u_p', name: 'Незнакомец', username: 'who', role: 'pending', createdAt: 5 },
        ],
        dictatorMode: true,
        registrationOpen: false,
        tvTokenVersion: 4,
        tvName: 'Гостиная',
      }),
    );
    const st = new JsonStore(d, { ownerEmail: OWNER });
    expect(st.homes).toHaveLength(1);
    const h = st.homes[0];
    expect(st.legacyHomeId).toBe(h.id);
    expect(h).toMatchObject({ name: 'Гостиная', tvName: 'Гостиная', tvTokenVersion: 4, dictatorMode: true });
    expect(st.memberRole(h, 'u_owner')).toBe('owner');
    expect(st.memberRole(h, 'u_co')).toBe('owner');
    expect(st.memberRole(h, 'u_zh')).toBe('guest'); // invited by e-mail
    expect(st.memberRole(h, 'u_g')).toBe('guest');
    expect(st.memberRole(h, 'u_p')).toBeNull();
    expect(st.statusOf(st.getAccount('u_p')!)).toBe('pending');
    expect(st.isAdmin(st.getAccount('u_owner')!)).toBe(true);
    expect(st.isAdmin(st.getAccount('u_co')!)).toBe(false); // .env names the admin
    expect(st.registration).toBe('closed');
    expect(fs.existsSync(path.join(d, 'store.json.v1.bak'))).toBe(true);
    // the migration is written once
    const again = new JsonStore(d, { ownerEmail: OWNER });
    expect(again.homes.map((x) => x.id)).toEqual([h.id]);
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe('http api', () => {
  it('health + config', async () => {
    const h = await request(srv.httpServer).get('/api/health');
    expect(h.body.ok).toBe(true);
    const c = await request(srv.httpServer).get('/api/config');
    expect(c.body).toMatchObject({ googleClientId: 'test-client', oauthConfigured: true, turn: true });
  });

  it('allows cross-origin API calls (Android app / TV client)', async () => {
    const pre = await request(srv.httpServer).options('/api/ice').set('Origin', 'https://localhost').set('Access-Control-Request-Headers', 'authorization');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect(pre.headers['access-control-allow-headers']).toMatch(/Authorization/);
    const c = await request(srv.httpServer).get('/api/config').set('Origin', 'https://localhost');
    expect(c.headers['access-control-allow-origin']).toBe('*');
  });

  it('exchanges google token for a session and serves ICE servers', async () => {
    const r = await request(srv.httpServer).post('/api/auth/google').send({ credential: 'g-owner' });
    expect(r.status).toBe(200);
    expect(r.body.user.role).toBe('owner');
    const me = await request(srv.httpServer).get('/api/auth/me').set('Authorization', `Bearer ${r.body.token}`);
    expect(me.body.user.email).toBe(OWNER);
    const ice = await request(srv.httpServer).get('/api/ice').set('Authorization', `Bearer ${r.body.token}`);
    expect(ice.body.iceServers.some((s: { urls: string | string[] }) => String(s.urls).includes('turn:'))).toBe(true);
  });

  it('puts strangers on the waiting list, rejects bad tokens', async () => {
    const r = await request(srv.httpServer).post('/api/auth/google').send({ credential: 'g-stranger' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('pending_approval');
    srv.store.setRegistration('closed');
    const r2 = await request(srv.httpServer).post('/api/auth/google').send({ credential: 'g-stranger' });
    expect(r2.body.error).toBe('pending_approval'); // already has a pending account
    expect(srv.store.findByGoogle('s1')?.status).toBe('pending');
    const bad = await request(srv.httpServer).post('/api/auth/google').send({ credential: 'nope' });
    expect(bad.status).toBe(401);
    const me = await request(srv.httpServer).get('/api/auth/me').set('Authorization', 'Bearer x.y');
    expect(me.status).toBe(401);
  });

  it('serves the SPA with fallback for /link/:code', async () => {
    fs.mkdirSync(path.join(dir, 'static'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'static', 'index.html'), '<html>remote</html>');
    const r = await request(srv.httpServer).get('/link/ABC123');
    expect(r.status).toBe(200);
    expect(r.text).toContain('remote');
    const api = await request(srv.httpServer).get('/api/unknown');
    expect(api.status).toBe(404);
  });
});

describe('socket hub', () => {
  it('authenticates owner and guest, rejects strangers', async () => {
    const o = await remote('g-owner');
    expect(o.res.ok).toBe(true);
    expect(o.res.user).toMatchObject({ role: 'owner', homeId, admin: true });
    expect(o.res.token).toBeTruthy();
    expect(o.sync.admin?.home?.id).toBe(homeId);
    expect(o.sync.admin?.server?.registration).toBe('approval');
    const g = await remote('g-guest');
    expect(g.res.user).toMatchObject({ role: 'guest', homeId });
    expect(g.res.user?.admin).toBeFalsy();
    expect(g.sync.admin).toBeNull();
    const x = await remote('g-stranger');
    expect(x.res).toMatchObject({ ok: false, error: 'pending_approval' });
  });

  it('session token keeps working without Google', async () => {
    const o = await remote('g-owner');
    const s = connect();
    const res = await emitAck<AuthResult>(s, Events.AUTH, { token: o.res.token });
    expect(res.ok).toBe(true);
    expect(res.user?.email).toBe(OWNER);
  });

  it('pairs a TV by code into the owner\'s home and relays commands with acks', async () => {
    const { s: guest } = await remote('g-guest');
    const tvA = connect();
    const start = await emitAck<LinkStartResult>(tvA, Events.LINK_START, { kind: 'tv', name: 'TV' });
    expect(start.url).toBe(`https://tv.example.com/link/${start.code}`);
    const info = await emitAck<{ ok: boolean; kind: string }>(guest, Events.LINK_INFO, { code: start.code!.toLowerCase() });
    expect(info).toMatchObject({ ok: true, kind: 'tv' });
    // a guest may not put a TV into somebody else's home
    const denied = await emitAck<{ ok: boolean; error: string }>(guest, Events.LINK_APPROVE, { code: start.code, homeId });
    expect(denied.error).toBe('owner_only');

    const tv = await pairedTv();
    tv.on(Events.CONTROL, (cmd: { type: string; _meta: { by: { email: string } } }, ack: (r: unknown) => void) => {
      ack({ ok: true, data: { got: cmd.type, by: cmd._meta.by.email } });
    });
    const res = await emitAck<{ ok: boolean; data: { got: string; by: string } }>(guest, Events.CONTROL, { type: 'PLAY_PAUSE' });
    expect(res).toEqual({ ok: true, data: { got: 'PLAY_PAUSE', by: GUEST } });
  });

  it('links a remote device to the approving user', async () => {
    const phone = connect();
    const start = await emitAck<LinkStartResult>(phone, Events.LINK_START, { kind: 'remote', name: 'Pixel' });
    const done = next<{ token: string }>(phone, Events.LINK_DONE);
    const { s: guest } = await remote('g-guest');
    expect((await emitAck<{ ok: boolean }>(guest, Events.LINK_APPROVE, { code: start.code })).ok).toBe(true);
    const { token } = await done;
    const res = await emitAck<AuthResult>(phone, Events.AUTH, { token });
    expect(res.user?.email).toBe(GUEST);
    expect(res.isTv).toBe(false);
  });

  it('reports tv_offline and tv_timeout', async () => {
    const { s: owner } = await remote('g-owner');
    expect(await emitAck(owner, Events.CATALOG_GET, {})).toEqual({ ok: false, error: 'tv_offline' });
    await pairedTv(); // never answers
    expect(await emitAck(owner, Events.CATALOG_GET, {})).toEqual({ ok: false, error: 'tv_timeout' });
  });

  it('enforces guest permissions and dictator mode', async () => {
    const tv = await pairedTv();
    let powerCalls = 0;
    tv.on(Events.POWER, (_p: unknown, ack: (r: unknown) => void) => {
      powerCalls++;
      ack({ ok: true });
    });
    tv.on(Events.TORRENT_ADD, (_p: unknown, ack: (r: unknown) => void) => ack({ ok: true }));
    tv.on(Events.CONTROL, (_p: unknown, ack: (r: unknown) => void) => ack({ ok: true }));
    const { s: guest } = await remote('g-guest');
    const { s: owner } = await remote('g-owner');

    expect(await emitAck(guest, Events.TORRENT_ADD, { magnet: 'magnet:?xt=urn:btih:abc' })).toEqual({ ok: true });
    expect(await emitAck(guest, Events.POWER, { action: 'shutdown' })).toEqual({ ok: false, error: 'forbidden' });
    expect(powerCalls).toBe(0);
    expect(await emitAck(owner, Events.POWER, { action: 'sleep' })).toEqual({ ok: true });
    expect(powerCalls).toBe(1);

    const admin = await emitAck<{ ok: boolean; data: { dictatorMode: boolean } }>(owner, Events.DICTATOR_MODE, { enabled: true });
    expect(admin.data.dictatorMode).toBe(true);
    expect(await emitAck(guest, Events.CONTROL, { type: 'PAUSE' })).toEqual({ ok: false, error: 'dictator_mode' });
    expect(await emitAck(owner, Events.CONTROL, { type: 'PAUSE' })).toEqual({ ok: true });
  });

  it('local-first: the TV offers its Wi-Fi address, the server hands members signed tickets', async () => {
    const tv = await pairedTv();
    const { s: guest } = await remote('g-guest');
    expect(await emitAck(guest, Events.DIRECT_TICKET)).toEqual({ ok: false, error: 'no_direct' });
    const key = 'a1'.repeat(32);
    // public addresses / odd urls are dropped: only the flat's own network
    tv.emit(Events.DIRECT_OFFER, { urls: ['http://192.168.1.20:8767', 'http://8.8.8.8:80', 'javascript:alert(1)'], key });
    await new Promise((r) => setTimeout(r, 50));
    const r = await emitAck<{ ok: boolean; data: { urls: string[]; ticket: string; exp: number } }>(guest, Events.DIRECT_TICKET);
    expect(r.ok).toBe(true);
    expect(r.data.urls).toEqual(['http://192.168.1.20:8767']);
    expect(r.data.exp).toBeGreaterThan(Date.now() + 3600_000);
    const [body, sig] = r.data.ticket.split('.');
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toMatchObject({ r: 'guest', d: false });
    expect(crypto.createHmac('sha256', key).update(body).digest('base64url')).toBe(sig);
    // a remote can't pretend to be the TV
    guest.emit(Events.DIRECT_OFFER, { urls: ['http://192.168.1.66:1'], key: 'b2'.repeat(32) });
    await new Promise((r) => setTimeout(r, 50));
    expect((await emitAck<{ data: { urls: string[] } }>(guest, Events.DIRECT_TICKET)).data.urls).toEqual(['http://192.168.1.20:8767']);
    // turned off on the TV
    tv.emit(Events.DIRECT_OFFER, { urls: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(await emitAck(guest, Events.DIRECT_TICKET)).toEqual({ ok: false, error: 'no_direct' });
  });

  it('advertises only the selected loopback instance without enabling LAN access', async () => {
    const tv = await pairedTv();
    const { s } = await remote('g-owner');
    const loopback = { port: 23145, instance: 'f'.repeat(48) };
    const key = 'b'.repeat(64);
    const ready = next(s, Events.DIRECT_OFFER);
    tv.emit(Events.DIRECT_OFFER, { key, urls: [], loopback });
    expect(await ready).toEqual({});
    expect(await emitAck(s, Events.DIRECT_TICKET)).toMatchObject({ ok: true, data: { urls: [], loopback } });
    const invalid = next(s, Events.DIRECT_OFFER);
    tv.emit(Events.DIRECT_OFFER, { key, urls: [], loopback: { ...loopback, port: 80 } });
    await invalid;
    expect(await emitAck(s, Events.DIRECT_TICKET)).toMatchObject({ ok: false });
  });

  it('caches TV broadcasts and sends them in SYNC', async () => {
    const tv = await pairedTv();
    const { s: owner } = await remote('g-owner');
    const got = next<{ title: string }>(owner, Events.PLAYER_STATE);
    tv.emit(Events.PLAYER_STATE, { title: 'Dune', status: 'playing' });
    expect((await got).title).toBe('Dune');
    tv.emit(Events.CATALOG, [{ id: 'm1', title: 'Dune' }]);
    await new Promise((r) => setTimeout(r, 50));
    const late = await remote('g-guest');
    expect(late.sync.player.title).toBe('Dune');
    expect(late.sync.catalog).toHaveLength(1);
    expect(late.sync.presence.tvConnected).toBe(true);
  });

  it('relays touchpad input (owner only, no acks) and caches app / YouTube state', async () => {
    const tv = await pairedTv();
    const got: unknown[] = [];
    tv.on(Events.INPUT, (p: unknown) => got.push(p));
    tv.on(Events.APPS_LAUNCH, (_p: unknown, ack: (r: unknown) => void) => ack({ ok: true }));
    const { s: owner } = await remote('g-owner');
    const { s: guest } = await remote('g-guest');
    owner.emit(Events.INPUT, { events: [{ t: 'move', dx: 5, dy: -3 }, { t: 'click' }] });
    guest.emit(Events.INPUT, { events: [{ t: 'click' }] });
    owner.emit(Events.INPUT, 'garbage');
    await new Promise((r) => setTimeout(r, 120));
    expect(got).toEqual([{ events: [{ t: 'move', dx: 5, dy: -3 }, { t: 'click' }] }]);
    // guests may still start the listed programs
    expect(await emitAck(guest, Events.APPS_LAUNCH, { id: 'jackbox' })).toEqual({ ok: true });

    tv.emit(Events.APPS_STATE, { windows: [{ hwnd: '1', title: 'Jackbox', pid: 2 }], tvboxForeground: false });
    tv.emit(Events.YOUTUBE_STATE, { open: true, mode: 'browse', signedIn: true });
    await new Promise((r) => setTimeout(r, 60));
    const late = await remote('g-owner');
    expect(late.sync.apps?.windows[0].title).toBe('Jackbox');
    expect(late.sync.youtube?.signedIn).toBe(true);
  });

  it('answers events it does not know (newer remote) with server_outdated', async () => {
    const { s: owner } = await remote('g-owner');
    expect(await emitAck(owner, 'future:feature', { x: 1 })).toEqual({ ok: false, error: 'server_outdated' });
    const cfg = await request(srv.httpServer).get('/api/config');
    expect(cfg.body.protocol).toBeGreaterThanOrEqual(2);
  });

  it('ignores broadcasts from non-TV sockets', async () => {
    const { s: owner } = await remote('g-owner');
    const { s: guest } = await remote('g-guest');
    let received = false;
    owner.on(Events.PLAYER_STATE, () => (received = true));
    guest.emit(Events.PLAYER_STATE, { title: 'fake' });
    await new Promise((r) => setTimeout(r, 100));
    expect(received).toBe(false);
  });

  it('relays WebRTC signaling between a remote and the TV', async () => {
    const tv = await pairedTv();
    const { s: phone } = await remote('g-guest');
    const tvGot = next<{ from: string; sid: string; payload: unknown; label: string }>(tv, Events.WEBRTC_OFFER);
    phone.emit(Events.WEBRTC_OFFER, { to: 'tv', sid: 's1', payload: { sdp: 'offer' } });
    const offer = await tvGot;
    expect(offer.from).toBe(phone.id);
    expect(offer.label).toBe('Guest');
    const phoneGot = next<{ from: string; payload: unknown }>(phone, Events.WEBRTC_ANSWER);
    tv.emit(Events.WEBRTC_ANSWER, { to: offer.from, sid: 's1', payload: { sdp: 'answer' } });
    expect(await phoneGot).toMatchObject({ from: 'tv', payload: { sdp: 'answer' } });
  });

  it('removing a guest takes them out of the home at once, unpair kicks the TV', async () => {
    const tv = await pairedTv();
    const { s: guest } = await remote('g-guest');
    const { s: owner } = await remote('g-owner');
    const resync = next<SyncPayload>(guest, Events.SYNC);
    const res = await emitAck<{ ok: boolean; data: { guests: unknown[] } }>(owner, Events.GUESTS_UPDATE, { remove: [GUEST] });
    expect(res.data.guests).toHaveLength(0);
    const after = await resync;
    expect(after.user?.homeId).toBeNull();
    expect(after.presence.tvConnected).toBe(false);
    expect(await emitAck(guest, Events.CONTROL, { type: 'PAUSE' })).toEqual({ ok: false, error: 'no_home' });

    const tvKicked = next<{ reason: string }>(tv, Events.KICKED);
    await emitAck(owner, Events.TV_UNPAIR, {});
    expect((await tvKicked).reason).toBe('unpaired');
  });

  it('guests cannot use admin events', async () => {
    const { s: guest } = await remote('g-guest');
    expect(await emitAck(guest, Events.GUESTS_UPDATE, { add: ['x@y.z'] })).toEqual({ ok: false, error: 'forbidden' });
    expect(await emitAck(guest, Events.ADMIN_GET, {})).toEqual({ ok: false, error: 'forbidden' });
  });

  it('accepts the legacy device token', async () => {
    const s = connect();
    const res = await emitAck<AuthResult>(s, Events.AUTH, { deviceToken: 'legacy-device' });
    expect(res).toMatchObject({ ok: true, isTv: true });
  });
});

describe('homes: isolated TVs on one server', () => {
  /** A second household: Bob registers (open registration) and pairs his own TV. */
  async function bobsHome() {
    srv.store.setRegistration('open');
    const bob = await remote('g-stranger');
    expect(bob.res.user).toMatchObject({ homeId: null, homes: [] });
    expect(bob.sync.presence.tvConnected).toBe(false);
    const resync = next<SyncPayload>(bob.s, Events.SYNC);
    const tv = await pairedTv(bob.s);
    const after = await resync;
    expect(after.user?.role).toBe('owner');
    expect(after.user?.homeId).toBeTruthy();
    expect(after.user?.homeId).not.toBe(homeId);
    return { bob: bob.s, bobHome: after.user!.homeId!, tv };
  }

  it('isolates two screens, selects by QR, refuses outsiders and unpairs only the selected TV', async () => {
    const a = await pairedTv();
    const { s: first } = await remote('g-owner');
    const { s: second } = await remote('g-owner');
    const b = await pairedTv(second, { homeId, name: 'Bedroom' });
    const seen: string[] = [];
    for (const [tv, label] of [[a, 'A'], [b, 'B']] as const) {
      tv.on(Events.CONTROL, (_, ack) => { seen.push(label); ack({ ok: true }); });
    }
    await emitAck(first, Events.CONTROL, {});
    await emitAck(second, Events.CONTROL, {});
    expect(seen).toEqual(['A', 'B']);
    const state = next<PlayerState>(second, Events.PLAYER_STATE);
    b.emit(Events.PLAYER_STATE, { title: 'Only B' });
    expect((await state).title).toBe('Only B');
    const list = srv.hub.presence(homeId).televisions!;
    expect(list.map(t => t.online)).toEqual([true, true]);
    expect(list[1].name).toBe('Bedroom');
    const code = (await emitAck<LinkStartResult>(b, Events.LINK_START, { kind: 'tv' })).code;
    const outsider = (await remote('g-stranger')).s;
    expect(await emitAck(outsider, Events.LINK_APPROVE, { code })).toMatchObject({ ok: false });
    expect(await emitAck(outsider, Events.TV_SWITCH, { tvId: list[1].id })).toMatchObject({ ok: false });
    expect(await emitAck(first, Events.LINK_APPROVE, { code })).toMatchObject({ ok: true });
    await emitAck(first, Events.CONTROL, {});
    expect(seen.pop()).toBe('B');
    const sync = next<SyncPayload>(first, Events.SYNC);
    await emitAck(first, Events.TV_SWITCH, { tvId: 'main' });
    expect((await sync).player.title).not.toBe('Only B');
    const kicked = next<{reason: string}>(b, Events.KICKED);
    await emitAck(second, Events.TV_UNPAIR, {});
    expect((await kicked).reason).toBe('unpaired');
    await emitAck(first, Events.CONTROL, {});
    expect(seen.pop()).toBe('A');
    expect(srv.hub.presence(homeId).televisions).toHaveLength(1);
  });

  it('steers the chosen screen over HTTPS (Android notification and volume keys), older apps included', async () => {
    const a = await pairedTv();
    const { s, res } = await remote('g-owner');
    const b = await pairedTv(s, { homeId, name: 'PC' });
    const seen: string[] = [];
    for (const [tv, label] of [[a, 'A'], [b, 'B']] as const) tv.on(Events.CONTROL, (_, ack) => { seen.push(label); ack({ ok: true }); });
    const id = srv.hub.presence(homeId).televisions![1].id;
    b.emit(Events.PLAYER_STATE, { title: 'On PC', status: 'playing', volume: 0.3 });
    const call = async (path: string, screen?: string, body?: object) => (await fetch(`http://localhost:${port}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${res.token}`, 'Content-Type': 'application/json', ...(screen ? { 'X-TVBox-Screen': screen } : {}) },
      body: body && JSON.stringify(body),
    })).json();
    await emitAck(s, Events.PING, {});
    const volume = { type: 'VOLUME', volume: 0.1 };
    // no header (apps before 3.3.10): the screen chosen in the app, for the state and for commands alike
    expect(await call('/api/player')).toMatchObject({ presence: { tvConnected: true, tvId: id }, data: { title: 'On PC' } });
    expect(await call('/api/control', undefined, volume)).toMatchObject({ ok: true });
    expect(await call('/api/player', id)).toMatchObject({ presence: { tvConnected: true, tvId: id } });
    expect(await call('/api/control', id, volume)).toMatchObject({ ok: true });
    expect(await call('/api/control', 'main', volume)).toMatchObject({ ok: true });
    expect(await call('/api/control', 'gone', volume)).toMatchObject({ ok: true });
    expect(seen).toEqual(['B', 'B', 'A', 'B']);
    // the first TV is off: a phone that never chose gets the one that is on
    a.disconnect();
    await vi.waitFor(() => expect(srv.hub.presence(homeId).tvConnected).toBe(false));
    expect((await remote('g-owner')).sync.presence).toMatchObject({ tvId: id, tvConnected: true });
  });

  it('cancels a transfer by rotating the code and moves only the chosen screen on confirmation', async () => {
    const a = await pairedTv();
    const old = srv.auth.issueTvToken(homeId, 'Living room');
    const second = await pairedTv('g-owner', { homeId, name: 'Kitchen' });
    const { bob, bobHome } = await bobsHome();
    const start = (move: boolean) => emitAck<LinkStartResult>(a, Events.LINK_START, { kind: 'tv', move });
    const cancelled = await start(true);
    await start(false);
    expect(await emitAck(bob, Events.LINK_APPROVE, { code: cancelled.code })).toMatchObject({ ok: false });
    const transfer = await start(true);
    const done = next<{ token: string }>(a, Events.LINK_DONE);
    expect(await emitAck(bob, Events.LINK_APPROVE, { code: transfer.code, homeId: bobHome })).toMatchObject({ ok: true });
    expect(srv.auth.verifySession(old)).toMatchObject({ ok: false });
    const token = (await done).token;
    a.disconnect();
    expect(await emitAck(connect(), Events.AUTH, { token })).toMatchObject({ ok: true, user: { homeId: bobHome } });
    expect(srv.hub.presence(bobHome).televisions).toHaveLength(2);
    const owner = await remote('g-owner');
    expect(owner.sync.presence).toMatchObject({ tvName: 'Kitchen', tvConnected: true });
    second.on(Events.CONTROL, (_, ack) => ack({ ok: true }));
    expect(await emitAck(owner.s, Events.CONTROL, {})).toMatchObject({ ok: true });
    expect(await emitAck(bob, Events.LINK_APPROVE, { code: transfer.code })).toMatchObject({ ok: false });
  });

  it('commands, state and presence never cross homes', async () => {
    const tvA = await pairedTv();
    const { bob, bobHome, tv: tvB } = await bobsHome();
    const { s: owner } = await remote('g-owner');
    const gotA: string[] = [];
    const gotB: string[] = [];
    tvA.on(Events.CONTROL, (c: { type: string }, ack: (r: unknown) => void) => (gotA.push(c.type), ack({ ok: true })));
    tvB.on(Events.CONTROL, (c: { type: string }, ack: (r: unknown) => void) => (gotB.push(c.type), ack({ ok: true })));
    expect(await emitAck(owner, Events.CONTROL, { type: 'A' })).toEqual({ ok: true });
    expect(await emitAck(bob, Events.CONTROL, { type: 'B' })).toEqual({ ok: true });
    expect(gotA).toEqual(['A']);
    expect(gotB).toEqual(['B']);

    // what TV A plays is seen in home A only
    const seenByBob: PlayerState[] = [];
    bob.on(Events.PLAYER_STATE, (p: PlayerState) => seenByBob.push(p));
    const ownerGot = next<PlayerState>(owner, Events.PLAYER_STATE);
    tvA.emit(Events.PLAYER_STATE, { title: 'Secret movie', status: 'playing' });
    tvA.emit(Events.CATALOG, [{ id: 'a1', title: 'My library' }]);
    expect((await ownerGot).title).toBe('Secret movie');
    await new Promise((r) => setTimeout(r, 80));
    expect(seenByBob).toHaveLength(0);
    const bob2 = await remote('g-stranger');
    expect(bob2.sync.player.title).not.toBe('Secret movie');
    expect(bob2.sync.catalog).toHaveLength(0);
    expect(bob2.sync.presence.remotes.map((r) => r.name)).toEqual(['Stranger']);
    // admin views do not leak either
    expect(bob2.sync.admin?.home?.id).toBe(bobHome);
    expect(bob2.sync.admin?.members?.map((m) => m.name)).toEqual(['Stranger']);
    expect(bob2.sync.admin?.server).toBeNull();

    // a TV cannot address a remote of another home
    let leaked = false;
    bob.on(Events.WEBRTC_ANSWER, () => (leaked = true));
    tvA.emit(Events.WEBRTC_ANSWER, { to: bob.id, sid: 'x', payload: {} });
    await new Promise((r) => setTimeout(r, 80));
    expect(leaked).toBe(false);

    // unpairing one home leaves the other TV alone
    let bKicked = false;
    tvB.on(Events.KICKED, () => (bKicked = true));
    const aKicked = next<{ reason: string }>(tvA, Events.KICKED);
    await emitAck(owner, Events.TV_UNPAIR, {});
    expect((await aKicked).reason).toBe('unpaired');
    await new Promise((r) => setTimeout(r, 80));
    expect(bKicked).toBe(false);
    expect(await emitAck(bob, Events.CONTROL, { type: 'still' })).toEqual({ ok: true });
  });

  it('owners manage only their own home', async () => {
    const { bob } = await bobsHome();
    const guestAcc = srv.store.findByGoogle('g1');
    await remote('g-guest'); // the guest of home A signs in
    const id = srv.store.findByGoogle('g1')!.id;
    expect(guestAcc ?? id).toBeTruthy();
    expect(await emitAck(bob, Events.MEMBER_REMOVE, { id })).toEqual({ ok: false, error: 'not_found' });
    expect(await emitAck(bob, Events.ACCOUNT_UPDATE, { id, role: 'owner' })).toEqual({ ok: false, error: 'not_found' });
    expect((await emitAck<{ ok: boolean }>(bob, Events.REGISTRATION_SET, { mode: 'open' })).ok).toBe(false);
    expect(srv.store.memberRole(srv.store.getHome(homeId), id)).toBe('guest');
  });

  it('invitation link: register into a home, join, switch between homes, leave', async () => {
    const code = srv.store.getHome(homeId)!.inviteCode;
    const info = await request(srv.httpServer).get(`/api/invite/${code}`);
    expect(info.body.data).toEqual({ homeName: 'Дом', ownerName: 'Owner' });
    expect((await request(srv.httpServer).get('/api/invite/NOPE1234')).status).toBe(404);

    // approval is needed normally — the invitation lets the person in right away
    const reg = await request(srv.httpServer).post('/api/auth/register').send({ username: 'zhenya', password: '1234', invite: code });
    expect(reg.status).toBe(200);
    expect(reg.body.user).toMatchObject({ role: 'guest', homeId });

    // Bob has his own home and joins home A too
    const { bob, bobHome } = await bobsHome();
    const resync = next<SyncPayload>(bob, Events.SYNC);
    const join = await emitAck<{ ok: boolean; data: { homeId: string } }>(bob, Events.HOME_JOIN, { code: code.toLowerCase() });
    expect(join.data.homeId).toBe(homeId);
    const s1 = await resync;
    expect(s1.user).toMatchObject({ homeId, role: 'guest' });
    expect(s1.user?.homes?.map((h) => h.role).sort()).toEqual(['guest', 'owner']);
    const back = next<SyncPayload>(bob, Events.SYNC);
    expect((await emitAck<{ ok: boolean }>(bob, Events.HOME_SWITCH, { homeId: bobHome })).ok).toBe(true);
    expect((await back).user).toMatchObject({ homeId: bobHome, role: 'owner' });
    expect(await emitAck(bob, Events.HOME_SWITCH, { homeId: 'h_other' })).toEqual({ ok: false, error: 'not_found' });
    // the only owner cannot leave, a guest can
    expect(await emitAck(bob, Events.HOME_LEAVE, { homeId: bobHome })).toEqual({ ok: false, error: 'last_owner' });
    expect((await emitAck<{ ok: boolean }>(bob, Events.HOME_LEAVE, { homeId })).ok).toBe(true);
    expect(srv.store.memberRole(srv.store.getHome(homeId), srv.store.findByGoogle('s1')!.id)).toBeNull();
    expect(await emitAck(bob, Events.HOME_JOIN, { code: 'WRONGCODE' })).toEqual({ ok: false, error: 'invite_invalid' });

    // a new invitation code makes the old link useless
    const { s: owner } = await remote('g-owner');
    const reset = await emitAck<{ ok: boolean; data: AdminState }>(owner, Events.HOME_INVITE_RESET, {});
    expect(reset.data.home?.inviteCode).not.toBe(code);
    expect(reset.data.home?.inviteUrl).toBe(`https://tv.example.com/join/${reset.data.home?.inviteCode}`);
    expect((await request(srv.httpServer).get(`/api/invite/${code}`)).status).toBe(404);
  });

  it('a second TV of the same owner goes into a new home on request', async () => {
    const { s: owner } = await remote('g-owner');
    await pairedTv(owner);
    const resync = next<SyncPayload>(owner, Events.SYNC);
    await pairedTv(owner, { homeId: 'new' });
    const s = await resync;
    expect(s.user?.homes).toHaveLength(2);
    expect(s.user?.homeId).not.toBe(homeId);
    await new Promise((r) => setTimeout(r, 80));
    expect(srv.hub.presence(s.user?.homeId).tvConnected).toBe(true);
    expect(srv.hub.presence(homeId).tvConnected).toBe(true);
  });

  it('deleting a home unpairs its TV and moves its people out', async () => {
    const tv = await pairedTv();
    const { s: guest } = await remote('g-guest');
    const { s: owner } = await remote('g-owner');
    const kicked = next<{ reason: string }>(tv, Events.KICKED);
    const moved = next<SyncPayload>(guest, Events.SYNC);
    expect((await emitAck<{ ok: boolean }>(owner, Events.HOME_DELETE, {})).ok).toBe(true);
    expect((await kicked).reason).toBe('unpaired');
    expect((await moved).user?.homeId).toBeNull();
    expect(srv.store.getHome(homeId)).toBeUndefined();
  });

  it('REST control acts on the user\'s current home', async () => {
    const tvA = await pairedTv();
    const { bob, tv: tvB } = await bobsHome();
    void bob;
    tvA.on(Events.CONTROL, (_c: unknown, ack: (r: unknown) => void) => ack({ ok: true, data: 'A' }));
    tvB.on(Events.CONTROL, (_c: unknown, ack: (r: unknown) => void) => ack({ ok: true, data: 'B' }));
    const g = await request(srv.httpServer).post('/api/auth/google').send({ credential: 'g-stranger' });
    const c = await request(srv.httpServer).post('/api/control').set('Authorization', `Bearer ${g.body.token}`).send({ type: 'PLAY_PAUSE' });
    expect(c.body).toEqual({ ok: true, data: 'B' });
  });

  it('TV tokens from before homes keep working after the migration', async () => {
    await srv.close();
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-legacy-'));
    fs.writeFileSync(
      path.join(d, 'store.json'),
      JSON.stringify({ guests: [], accounts: [{ id: 'u1', name: 'Owner', google: { sub: 'o1', email: OWNER }, role: 'owner', createdAt: 1 }], tvTokenVersion: 2, tvName: 'TV' }),
    );
    srv = createServer({ ...env(), DATA_DIR: d }, { verifyGoogle, tvTimeoutMs: 500 });
    port = await srv.listen(0);
    const old = signToken({ k: 'tv', v: 2, name: 'TV', iat: Date.now() }, 'x'.repeat(64));
    const tv = connect();
    const res = await emitAck<AuthResult>(tv, Events.AUTH, { token: old });
    expect(res).toMatchObject({ ok: true, isTv: true });
    tv.on(Events.CONTROL, (_c: unknown, ack: (r: unknown) => void) => ack({ ok: true }));
    const { s: owner, res: me } = await remote('g-owner');
    expect(me.user?.homeId).toBe(srv.store.legacyHomeId);
    expect(await emitAck(owner, Events.CONTROL, { type: 'X' })).toEqual({ ok: true });
    const stale = signToken({ k: 'tv', v: 1, name: 'TV', iat: Date.now() }, 'x'.repeat(64));
    expect(await emitAck(connect(), Events.AUTH, { token: stale })).toMatchObject({ ok: false, error: 'tv_unpaired' });
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe('login / password accounts', () => {
  const post = (url: string, body: unknown, token?: string) => {
    const r = request(srv.httpServer).post(url).send(body as object);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  it('registration waits for owner approval, then login works', async () => {
    const reg = await post('/api/auth/register', { username: 'Vasya', password: '1234', name: 'Вася' });
    expect(reg.status).toBe(202);
    expect(reg.body).toMatchObject({ ok: false, error: 'pending_approval', pending: true });
    expect((await post('/api/auth/login', { username: 'vasya', password: '1234' })).body.error).toBe('pending_approval');
    expect((await post('/api/auth/login', { username: 'vasya', password: 'nope' })).body.error).toBe('invalid_credentials');
    expect((await post('/api/auth/register', { username: 'vasya', password: '1234' })).body.error).toBe('username_taken');
    expect((await post('/api/auth/register', { username: 'x', password: '1' })).body.error).toBe('bad_username');

    const { s: owner } = await remote('g-owner');
    const acc = srv.store.findByUsername('vasya')!;
    const res = await emitAck<{ ok: boolean; data: AdminState }>(owner, Events.ACCOUNT_UPDATE, { id: acc.id, role: 'guest' });
    expect(res.data.server?.pending).toHaveLength(0);
    expect(res.data.server?.accounts.some((a) => a.id === acc.id)).toBe(true);
    // approved, but not in anybody's home
    expect(res.data.members?.some((a) => a.id === acc.id)).toBe(false);

    const login = await post('/api/auth/login', { username: 'VASYA', password: '1234' });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ username: 'vasya', name: 'Вася', homeId: null, homes: [] });
    const s = connect();
    expect((await emitAck<AuthResult>(s, Events.AUTH, { token: login.body.token })).ok).toBe(true);

    // the server admin deletes the account → kicked, token stops working
    const kicked = next<{ reason: string }>(s, Events.KICKED);
    await emitAck(owner, Events.ACCOUNT_DELETE, { id: acc.id });
    expect((await kicked).reason).toBe('removed');
    expect((await request(srv.httpServer).get('/api/auth/me').set('Authorization', `Bearer ${login.body.token}`)).status).toBe(401);
  });

  it('closed registration is rejected, open registration lets people in at once', async () => {
    srv.store.setRegistration('closed');
    expect((await post('/api/auth/register', { username: 'petya', password: '1234' })).body.error).toBe('registration_closed');
    srv.store.setRegistration('open');
    const r = await post('/api/auth/register', { username: 'petya', password: '1234' });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ homeId: null });
  });

  it('first account runs the server when Google sign-in is not configured', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-nogoogle-'));
    const s2 = createServer({ ...env(), GOOGLE_CLIENT_ID: '', OWNER_EMAIL: '', DATA_DIR: d });
    const a = await request(s2.httpServer).post('/api/auth/register').send({ username: 'admin', password: '0000' });
    expect(a.body.user.admin).toBe(true);
    const b = await request(s2.httpServer).post('/api/auth/register').send({ username: 'guest1', password: '0000' });
    expect(b.body.error).toBe('pending_approval');
    await s2.close();
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('links a password to a Google account and Google to a password account', async () => {
    const g = await post('/api/auth/google', { credential: 'g-owner' });
    const token = g.body.token as string;
    const set = await post('/api/account/password', { username: 'boss', password: 'qwerty' }, token);
    expect(set.body).toMatchObject({ ok: true, data: { hasPassword: true, username: 'boss', google: { email: OWNER } } });
    const login = await post('/api/auth/login', { username: 'boss', password: 'qwerty' });
    expect(login.body.user).toMatchObject({ role: 'owner', email: OWNER });
    // changing the password needs the current one
    expect((await post('/api/account/password', { password: 'zzzz' }, token)).body.error).toBe('wrong_password');
    const me = await request(srv.httpServer).get('/api/account').set('Authorization', `Bearer ${login.body.token}`);
    expect(me.body.data.role).toBe('owner');

    srv.store.setRegistration('open');
    await post('/api/auth/register', { username: 'local1', password: '1111' });
    const l = await post('/api/auth/login', { username: 'local1', password: '1111' });
    expect((await post('/api/account/google', { credential: 'g-owner' }, l.body.token)).body.error).toBe('google_in_use');
    const link = await post('/api/account/google', { credential: 'g-guest' }, l.body.token);
    expect(link.body.data.google.email).toBe(GUEST);
    const unlink = await request(srv.httpServer).delete('/api/account/google').set('Authorization', `Bearer ${l.body.token}`);
    expect(unlink.body.ok).toBe(true);
  });

  it('keeps sessions issued by TVBox 2.0 (sub = Google id)', async () => {
    const legacy = signToken({ k: 'user', sub: 'o1', email: OWNER, name: 'Owner', iat: Date.now() }, 'x'.repeat(64));
    const me = await request(srv.httpServer).get('/api/auth/me').set('Authorization', `Bearer ${legacy}`);
    expect(me.body.user.role).toBe('owner');
  });
});

describe('REST control (Android background service)', () => {
  it('relays commands and returns the player state', async () => {
    const tv = await pairedTv();
    tv.on(Events.CONTROL, (cmd: { type: string }, ack: (r: unknown) => void) => ack({ ok: true, data: cmd.type }));
    tv.emit(Events.PLAYER_STATE, { title: 'Song', status: 'playing' });
    const g = await request(srv.httpServer).post('/api/auth/google').send({ credential: 'g-guest' });
    await new Promise((r) => setTimeout(r, 50));
    const st = await request(srv.httpServer).get('/api/player').set('Authorization', `Bearer ${g.body.token}`);
    expect(st.body.data.title).toBe('Song');
    const c = await request(srv.httpServer).post('/api/control').set('Authorization', `Bearer ${g.body.token}`).send({ type: 'PLAY_PAUSE' });
    expect(c.body).toEqual({ ok: true, data: 'PLAY_PAUSE' });
    const p = await request(srv.httpServer).post('/api/control').send({ type: 'PLAY_PAUSE' });
    expect(p.status).toBe(401);
  });
});

describe('guest jukebox (party mode)', () => {
  type Cmd = { type: string; request?: { source: string; url?: string; track?: { title: string } }; by?: string; _meta?: unknown };
  /** A TV that answers commands and keeps a queue like the real one */
  async function partyTv() {
    const tv = await pairedTv();
    const cmds: Cmd[] = [];
    const queue: { id: string; title: string; by?: string }[] = [];
    tv.on(Events.CONTROL, (cmd: Cmd, ack: (r: unknown) => void) => {
      cmds.push(cmd);
      if (cmd.type === 'QUEUE_ADD') {
        queue.push({ id: String(queue.length + 1), title: cmd.request?.track?.title || 'YouTube', by: cmd.by });
        tv.emit(Events.PLAYER_STATE, { source: 'youtube', status: 'playing', title: 'Now', queue, updatedAt: Date.now() });
      }
      ack({ ok: true });
    });
    tv.on(Events.MUSIC_SOURCES, (_p: unknown, ack: (r: unknown) => void) => ack({ ok: true, data: [{ id: 'jf' }] }));
    tv.on(Events.MUSIC_SEARCH, (p: { query: string }, ack: (r: unknown) => void) =>
      ack({ ok: true, data: { tracks: Array.from({ length: 40 }, (_, i) => ({ id: `jf:${i}`, sourceId: 'jf', itemId: String(i), title: `${p.query} ${i}` })), albums: [{ id: 'x' }] } }),
    );
    return { tv, cmds };
  }
  const http = () => request(srv.httpServer);
  const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

  it('owner turns it on: the TV gets the QR, guests add YouTube links without an account', async () => {
    const { tv, cmds } = await partyTv();
    const { s: owner } = await remote('g-owner');
    expect((await http().get('/api/party/ABCDEF')).status).toBe(404);

    const shown = next<{ code: string; url: string } | null>(tv, Events.PARTY);
    const on = await emitAck<{ ok: boolean; data: { code: string; url: string } }>(owner, Events.PARTY_SET, { on: true });
    expect(on.ok).toBe(true);
    const party = await shown;
    expect(party?.url).toBe(`https://tv.example.com/party/${on.data.code}`);

    const info = await http().get(`/api/party/${on.data.code.toLowerCase()}`);
    expect(info.status).toBe(200);
    expect(info.body.data).toMatchObject({ homeName: 'Дом', tvOnline: true, music: true, queue: [] });

    const add = await http().post(`/api/party/${on.data.code}/add`).send({ name: ' Петя <b> ', guest: 'g1', url: 'https://youtu.be/dQw4w9WgXcQ?t=5' });
    expect(add.body).toEqual({ ok: true });
    const q = cmds.find((c) => c.type === 'QUEUE_ADD')!;
    expect(q.request).toEqual({ source: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    expect(q.by).toBe('Петя b');
    await wait();
    const after = await http().get(`/api/party/${on.data.code}`);
    expect(after.body.data.queue).toEqual([{ id: '1', title: 'YouTube', by: 'Петя b' }]);
  });

  it('accepts only YouTube links and music tracks, never other commands', async () => {
    const { cmds } = await partyTv();
    const { s: owner } = await remote('g-owner');
    const { data } = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    const url = `/api/party/${data.code}/add`;
    expect((await http().post(url).send({ name: 'A', guest: 'a1', url: 'https://evil.example.com/x.mp4' })).body.error).toBe('youtube_only');
    expect((await http().post(url).send({ name: 'A', guest: 'a2', url: 'https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG' })).body.error).toBe('playlist_not_allowed');
    expect((await http().post(url).send({ name: 'A', guest: 'a3', type: 'STOP' })).status).toBe(400);
    expect((await http().post(url).send({ name: 'A', guest: 'a4', track: { sourceId: '../x', itemId: '1', title: 'x' } })).body.error).toBe('bad_track');
    const ok = await http().post(url).send({ name: 'A', guest: 'a5', track: { sourceId: 'jf', itemId: '42', title: 'Song', artist: 'Band', path: 'C:\\secret', extra: { x: 1 } } });
    expect(ok.body.ok).toBe(true);
    const sent = cmds.filter((c) => c.type !== 'QUEUE_ADD');
    expect(sent).toEqual([]);
    const track = cmds[0].request!.track as Record<string, unknown>;
    expect(track).toMatchObject({ id: 'jf:42', sourceId: 'jf', itemId: '42', title: 'Song', artist: 'Band' });
    expect(track.path).toBeUndefined();
    expect(track.extra).toBeUndefined();
  });

  it('throttles each guest and caps their songs in the queue', async () => {
    await partyTv();
    const { s: owner } = await remote('g-owner');
    const { data } = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    const url = `/api/party/${data.code}/add`;
    const yt = (n: number) => `https://youtu.be/abcdefghi${String(n).padStart(2, '0')}`;
    // three in a row from the search are fine, the fourth right away is not
    for (let i = 1; i <= 3; i++) expect((await http().post(url).send({ name: 'Оля', guest: 'o', url: yt(i) })).body.ok).toBe(true);
    const fast = await http().post(url).send({ name: 'Оля', guest: 'o', url: yt(4) });
    expect(fast.status).toBe(429);
    expect(fast.body.error).toBe('too_fast');
    // other guests are not slowed down by Оля
    for (let i = 0; i < 2; i++) {
      expect((await http().post(url).send({ name: 'Оля', guest: `o${i}`, url: yt(10 + i) })).body.ok).toBe(true);
      await wait(20);
    }
    // five of Оля's songs are waiting: the sixth has to wait for one of them to play
    await wait();
    const limit = await http().post(url).send({ name: 'Оля', guest: 'o9', url: yt(30) });
    expect(limit.body.error).toBe('guest_limit');
    expect((await http().post(url).send({ name: 'Ваня', guest: 'v', url: yt(31) })).body.ok).toBe(true);
  });

  it('music search goes to the TV and returns tracks only', async () => {
    await partyTv();
    const { s: owner } = await remote('g-owner');
    const { data } = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    const r = await http().get(`/api/party/${data.code}/search`).query({ q: 'Пикник', guest: 's' });
    expect(r.body.ok).toBe(true);
    expect(r.body.data).toHaveLength(30);
    expect(r.body.data[0]).toMatchObject({ title: 'Пикник 0' });
    expect((await http().get(`/api/party/${data.code}/search`).query({ q: 'x', guest: 's2' })).body.data).toEqual([]);
  });

  it('only owners switch it, turning it off closes the page at once', async () => {
    const tv = await pairedTv();
    const { s: guest } = await remote('g-guest');
    expect((await emitAck<{ ok: boolean; error: string }>(guest, Events.PARTY_SET, { on: true })).error).toBe('forbidden');
    const { s: owner } = await remote('g-owner');
    const { data } = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    // turning it on twice keeps the same code (the QR on the TV stays valid)
    const again = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    expect(again.data.code).toBe(data.code);
    const hidden = next<unknown>(tv, Events.PARTY);
    const off = await emitAck<{ ok: boolean; data: unknown }>(owner, Events.PARTY_SET, { on: false });
    expect(off).toEqual({ ok: true, data: null });
    expect(await hidden).toBeNull();
    expect((await http().get(`/api/party/${data.code}`)).status).toBe(404);
    expect((await http().post(`/api/party/${data.code}/add`).send({ name: 'x', url: 'https://youtu.be/dQw4w9WgXcQ' })).status).toBe(404);
  });

  it('the TV gets the QR again after reconnecting; remotes see it in SYNC', async () => {
    await pairedTv();
    const { s: owner } = await remote('g-owner');
    const { data } = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    const { sync } = await remote('g-guest');
    expect(sync.party?.code).toBe(data.code);
  });

  it('system monitor: owner only, guests cannot look or close programs', async () => {
    const tv = await pairedTv();
    tv.on(Events.SYSTEM_STATS, (_p: unknown, ack: (r: unknown) => void) => ack({ ok: true, data: { cpu: { load: 5 } } }));
    tv.on(Events.SYSTEM_KILL, (p: { pid: number }, ack: (r: unknown) => void) => ack({ ok: true, data: p.pid }));
    const { s: guest } = await remote('g-guest');
    expect((await emitAck<{ error: string }>(guest, Events.SYSTEM_STATS, {})).error).toBe('forbidden');
    expect((await emitAck<{ error: string }>(guest, Events.SYSTEM_KILL, { pid: 1 })).error).toBe('forbidden');
    const { s: owner } = await remote('g-owner');
    expect(await emitAck(owner, Events.SYSTEM_STATS, {})).toEqual({ ok: true, data: { cpu: { load: 5 } } });
    expect(await emitAck(owner, Events.SYSTEM_KILL, { pid: 77 })).toEqual({ ok: true, data: 77 });
  });

  it('a TV that is off: the page says so, songs are not accepted', async () => {
    const tv = await pairedTv();
    const { s: owner } = await remote('g-owner');
    const { data } = await emitAck<{ data: { code: string } }>(owner, Events.PARTY_SET, { on: true });
    tv.close();
    await wait(100);
    expect((await http().get(`/api/party/${data.code}`)).body.data.tvOnline).toBe(false);
    expect((await http().post(`/api/party/${data.code}/add`).send({ name: 'x', url: 'https://youtu.be/dQw4w9WgXcQ' })).body.error).toBe('tv_offline');
  });
});

describe('releases', () => {
  it('accepts uploads with the release token and serves downloads', async () => {
    const body = Buffer.alloc(4096, 7);
    const bad = await request(srv.httpServer).post('/api/releases/android?version=2.1.0&file=TVBox.apk').set('Authorization', 'Bearer nope').send(body);
    expect(bad.status).toBe(401);
    const up = await request(srv.httpServer)
      .post('/api/releases/android?version=2.1.0&file=TVBox-Remote-2.1.0.apk')
      .set('Authorization', 'Bearer rel-token')
      .set('Content-Type', 'application/octet-stream')
      .send(body);
    expect(up.body.data).toMatchObject({ version: '2.1.0', size: 4096, url: '/downloads/android/TVBox-Remote-2.1.0.apk' });
    const m = await request(srv.httpServer).get('/api/releases');
    expect(m.body.data.android.version).toBe('2.1.0');
    const dl = await request(srv.httpServer).get('/download/android').redirects(1).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toContain('TVBox-Remote-2.1.0.apk');
    expect((dl.body as Buffer).length).toBe(4096);
    // a newer build replaces the old file
    await request(srv.httpServer).post('/api/releases/android?version=2.1.1&file=TVBox-Remote-2.1.1.apk').set('Authorization', 'Bearer rel-token').send(body);
    expect(fs.readdirSync(path.join(dir, 'releases', 'android'))).toEqual(['TVBox-Remote-2.1.1.apk']);
  });
});

describe('twitch (official Helix API through the server)', () => {
  it('admin connects keys; signed-in users search, see popular and live channels', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-twitch-'));
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).startsWith('https://id.twitch.tv/oauth2/token')) {
        const body = String(init?.body || '');
        return body.includes('client_secret=goodsecret0000000000000000000')
          ? new Response(JSON.stringify({ access_token: 'app-token', expires_in: 5000000 }))
          : new Response('{"status":403}', { status: 403 });
      }
      const h = new Headers(init?.headers);
      if (h.get('Authorization') !== 'Bearer app-token') return new Response('', { status: 401 });
      if (String(url).includes('/search/channels'))
        return new Response(JSON.stringify({ data: [
          { broadcaster_login: 'sleepy', display_name: 'Sleepy', is_live: false, title: '', game_name: '', thumbnail_url: 'a.png' },
          { broadcaster_login: 'lofigirl', display_name: 'Lofi Girl', is_live: true, title: 'beats', game_name: 'Music', thumbnail_url: 'b.png' },
        ] }));
      if (String(url).includes('/search/categories'))
        return new Response(JSON.stringify({ data: [{ id: '509658', name: 'Just Chatting', box_art_url: 'https://x/ttv-boxart/509658-52x72.jpg' }] }));
      if (String(url).includes('/streams?first=40&game_id=509658'))
        return new Response(JSON.stringify({ data: [{ user_login: 'chatter', user_name: 'Chatter', title: 'hi', game_name: 'Just Chatting', viewer_count: 5, thumbnail_url: 'https://x/{width}x{height}.jpg' }] }));
      if (String(url).includes('/streams'))
        return new Response(JSON.stringify({ data: [{ user_login: 'lofigirl', user_name: 'Lofi Girl', title: 'beats to relax', game_name: 'Music', viewer_count: 12000, thumbnail_url: 'https://x/{width}x{height}.jpg' }] }));
      if (String(url).includes('/users'))
        return new Response(JSON.stringify({ data: [{ login: 'lofigirl', display_name: 'Lofi Girl', profile_image_url: 'l.png' }, { login: 'sleepy', display_name: 'Sleepy', profile_image_url: 's.png' }] }));
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const s2 = createServer({ ...env(), GOOGLE_CLIENT_ID: '', OWNER_EMAIL: '', DATA_DIR: d }, { fetch: fake });
    const admin = (await request(s2.httpServer).post('/api/auth/register').send({ username: 'admin', password: '0000' })).body.token as string;
    s2.store.setRegistration('open');
    const user = (await request(s2.httpServer).post('/api/auth/register').send({ username: 'kid', password: '0000' })).body.token as string;
    const get = (p: string, t = admin) => request(s2.httpServer).get(p).set('Authorization', `Bearer ${t}`);

    expect((await request(s2.httpServer).get('/api/twitch/status')).status).toBe(401);
    expect((await get('/api/twitch/status')).body.data).toEqual({ configured: false, fromEnv: false, canSetKeys: true });
    expect((await get('/api/twitch/search?q=lofi')).status).toBe(404);
    // only the admin sets keys; wrong ones are refused before saving
    expect((await request(s2.httpServer).post('/api/twitch/keys').set('Authorization', `Bearer ${user}`).send({ clientId: 'a'.repeat(30), clientSecret: 'b'.repeat(30) })).status).toBe(403);
    expect((await request(s2.httpServer).post('/api/twitch/keys').set('Authorization', `Bearer ${admin}`).send({ clientId: 'a'.repeat(30), clientSecret: 'b'.repeat(30) })).body.error).toBe('twitch_bad_keys');
    const saved = await request(s2.httpServer).post('/api/twitch/keys').set('Authorization', `Bearer ${admin}`).send({ clientId: 'clientid00000000000000000000', clientSecret: 'goodsecret0000000000000000000' });
    expect(saved.body).toEqual({ ok: true });
    expect((await get('/api/twitch/status', user)).body.data).toMatchObject({ configured: true, canSetKeys: false });

    const found = (await get('/api/twitch/search?q=lofi', user)).body.data;
    // what is live now, with real viewers and previews; offline channels separately; categories
    expect(found.live.map((c: { login: string }) => c.login)).toEqual(['lofigirl']);
    expect(found.live[0]).toMatchObject({ live: true, viewers: 12000, image: 'https://x/640x360.jpg' });
    expect(found.offline.map((c: { login: string }) => c.login)).toEqual(['sleepy']);
    expect(found.categories).toEqual([{ id: '509658', name: 'Just Chatting', image: 'https://x/ttv-boxart/509658-285x380.jpg' }]);
    const cat = (await get('/api/twitch/category?id=509658&lang=ru', user)).body.data;
    expect(cat.map((c: { login: string }) => c.login)).toEqual(['chatter']);
    expect((await get('/api/twitch/category?id=..%2Fx', user)).body.data).toEqual([]);
    expect((await get('/api/twitch/top?lang=ru', user)).body.data[0]).toMatchObject({ login: 'lofigirl', live: true });
    const live = (await get('/api/twitch/live?logins=lofigirl,sleepy,bad%20name', user)).body.data;
    expect(live).toEqual([
      expect.objectContaining({ login: 'lofigirl', live: true, avatar: 'l.png' }),
      expect.objectContaining({ login: 'sleepy', live: false, avatar: 's.png' }),
    ]);
    // answers are cached: the same search does not go to Twitch again
    const before = calls.length;
    await get('/api/twitch/search?q=lofi', user);
    expect(calls.length).toBe(before);
    // keys survive a restart
    await s2.close();
    const s3 = createServer({ ...env(), GOOGLE_CLIENT_ID: '', OWNER_EMAIL: '', DATA_DIR: d }, { fetch: fake });
    expect((await request(s3.httpServer).get('/api/twitch/status').set('Authorization', `Bearer ${user}`)).body.data.configured).toBe(true);
    await s3.close();
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe('youtube (official Data API, each person connects their own account)', () => {
  it('connects through Google, shows subscriptions, playlists, comments, rates videos', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-yt-'));
    const calls: string[] = [];
    let refreshOk = true;
    const vid = (id: string, ch = 'UCaaaaaaaaaaaaaaaaaaaaaa', at = '2026-11-01T10:00:00Z') => ({
      id,
      snippet: { title: `Video ${id}`, channelId: ch, channelTitle: 'Chan', publishedAt: at, thumbnails: { high: { url: `https://i/${id}.jpg` } }, description: 'desc' },
      contentDetails: { duration: 'PT1H2M3S' },
      statistics: { viewCount: '1000', likeCount: '50', commentCount: '7' },
    });
    const fake = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method || 'GET'} ${u}`);
      if (u === 'https://oauth2.googleapis.com/token') {
        const b = String(init?.body || '');
        if (b.includes('grant_type=authorization_code')) return b.includes('code=good') ? new Response(JSON.stringify({ access_token: 'acc1', refresh_token: 'ref1', expires_in: 3600 })) : new Response('{"error":"invalid_grant"}', { status: 400 });
        return refreshOk ? new Response(JSON.stringify({ access_token: 'acc2', expires_in: 3600 })) : new Response('{"error":"invalid_grant"}', { status: 400 });
      }
      if (u.startsWith('https://oauth2.googleapis.com/revoke')) return new Response('{}');
      const h = new Headers(init?.headers);
      if (!/^Bearer acc[12]$/.test(h.get('Authorization') || '')) return new Response('{"error":{"errors":[{"reason":"authError"}]}}', { status: 401 });
      if (u.includes('/channels?part=snippet&mine=true')) return new Response(JSON.stringify({ items: [{ id: 'UCmeeeeeeeeeeeeeeeeeeeee', snippet: { title: 'Вова', thumbnails: { default: { url: 'me.jpg' } } } }] }));
      if (u.includes('/subscriptions?')) return new Response(JSON.stringify({ items: [{ snippet: { title: 'Chan', resourceId: { channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa' }, thumbnails: { default: { url: 'a.jpg' } } } }] }));
      if (u.includes('/channels?part=contentDetails&id=')) return new Response(JSON.stringify({ items: [{ contentDetails: { relatedPlaylists: { uploads: 'UUaaaaaaaaaaaaaaaaaaaaaa' } } }] }));
      if (u.includes('/playlistItems?part=contentDetails&maxResults=5&playlistId=UUaaaa'))
        return new Response(JSON.stringify({ items: [{ contentDetails: { videoId: 'aaaaaaaaaa1', videoPublishedAt: '2026-11-01T10:00:00Z' } }, { contentDetails: { videoId: 'aaaaaaaaaa2', videoPublishedAt: '2026-11-02T10:00:00Z' } }] }));
      if (u.includes('/videos?part=snippet,contentDetails,statistics&id=')) {
        const ids = new URL(u).searchParams.get('id')!.split(',');
        return new Response(JSON.stringify({ items: ids.map((i) => vid(i)) }));
      }
      if (u.includes('/videos/getRating')) return new Response(JSON.stringify({ items: [{ videoId: 'aaaaaaaaaa1', rating: 'like' }] }));
      if (u.includes('/videos/rate')) return new Response(null, { status: 204 });
      if (u.includes('myRating=like')) return new Response(JSON.stringify({ items: [vid('aaaaaaaaaa1')] }));
      if (u.includes('/playlists?')) return new Response(JSON.stringify({ items: [{ id: 'PLxxxxxxxxxxxx', snippet: { title: 'Музыка' }, contentDetails: { itemCount: 12 } }] }));
      if (u.includes('/commentThreads')) return new Response(JSON.stringify({ items: [{ id: 'c1', snippet: { totalReplyCount: 2, topLevelComment: { snippet: { authorDisplayName: 'Аня', textOriginal: 'Класс', likeCount: 3, publishedAt: '2026-11-01T11:00:00Z' } } } }], nextPageToken: 'p2' }));
      if (u.includes('/search?')) return new Response('{"error":{"errors":[{"reason":"quotaExceeded"}]}}', { status: 403 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const s2 = createServer({ ...env(), GOOGLE_CLIENT_ID: '', OWNER_EMAIL: '', DATA_DIR: d, PUBLIC_URL: 'https://tv.example.com' }, { fetch: fake });
    const admin = (await request(s2.httpServer).post('/api/auth/register').send({ username: 'admin', password: '0000' })).body.token as string;
    s2.store.setRegistration('open');
    const kid = (await request(s2.httpServer).post('/api/auth/register').send({ username: 'kid', password: '0000' })).body.token as string;
    const get = (p: string, t = admin) => request(s2.httpServer).get(p).set('Authorization', `Bearer ${t}`);
    const post = (p: string, body: object, t = admin) => request(s2.httpServer).post(p).set('Authorization', `Bearer ${t}`).send(body);

    expect((await get('/api/youtube/status')).body.data).toEqual({ configured: false, connected: false, canSetKeys: true, redirectUri: 'https://tv.example.com/api/youtube/callback' });
    expect((await get('/api/youtube/connect')).body.error).toBe('youtube_not_configured');
    expect((await post('/api/youtube/keys', { clientId: 'x.apps.googleusercontent.com', clientSecret: 'GOCSPX-abcdefghijklmnopqrstuv' }, kid)).status).toBe(403);
    expect((await post('/api/youtube/keys', { clientId: 'nope', clientSecret: 'x' })).body.error).toBe('youtube_bad_keys');
    expect((await post('/api/youtube/keys', { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-abcdefghijklmnopqrstuv' })).body.ok).toBe(true);

    // connecting: the phone opens Google; Google comes back to the callback with the signed state
    const url = new URL((await get('/api/youtube/connect')).body.data.url);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/youtube.force-ssl');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('redirect_uri')).toBe('https://tv.example.com/api/youtube/callback');
    const state = url.searchParams.get('state')!;
    expect((await request(s2.httpServer).get(`/api/youtube/callback?state=${state}x&code=good`)).status).toBe(400);
    const cb = await request(s2.httpServer).get(`/api/youtube/callback?state=${encodeURIComponent(state)}&code=good`);
    expect(cb.status).toBe(200);
    expect(cb.text).toContain('YouTube подключён');
    expect((await get('/api/youtube/status')).body.data).toMatchObject({ configured: true, connected: true, channel: { title: 'Вова', avatar: 'me.jpg' } });
    // someone else's account is not connected by that
    expect((await get('/api/youtube/status', kid)).body.data.connected).toBe(false);
    expect((await get('/api/youtube/feed', kid)).body.error).toBe('youtube_not_connected');

    const feed = (await get('/api/youtube/feed')).body.data;
    expect(feed.map((v: { id: string }) => v.id)).toEqual(['aaaaaaaaaa2', 'aaaaaaaaaa1']);
    expect(feed[0]).toMatchObject({ duration: 3723, views: 1000, channel: 'Chan', thumb: 'https://i/aaaaaaaaaa2.jpg' });
    // the TV of that home shows the newest of the owner's subscriptions on its home screen
    const adminId = s2.store.accounts.find((x) => x.username === 'admin')!.id;
    const homeId = s2.store.homesOf(adminId)[0]?.home.id ?? s2.store.createHome(adminId, 'Дом').id;
    const tvToken = s2.auth.issueTvToken(homeId, 'TV');
    expect((await request(s2.httpServer).get('/api/tv/home')).status).toBe(401);
    expect((await get('/api/tv/home')).status).toBe(401); // a person, not a TV
    const th = (await get('/api/tv/home?twitch=shroud', tvToken)).body;
    expect(th.ok).toBe(true);
    expect(th.data.youtube.map((v: { id: string }) => v.id)).toEqual(['aaaaaaaaaa2', 'aaaaaaaaaa1']);
    expect(th.data.twitch).toEqual([]); // Twitch is not set up on this server
    const before = calls.length;
    await get('/api/tv/home', tvToken); // kept for a while: the quota is shared by the whole home
    expect(calls.length).toBe(before);
    expect((await get('/api/youtube/playlists')).body.data.map((p: { id: string }) => p.id)).toEqual(['liked', 'PLxxxxxxxxxxxx']);
    expect((await get('/api/youtube/playlist?id=liked')).body.data.videos[0].id).toBe('aaaaaaaaaa1');
    expect((await get('/api/youtube/video?id=aaaaaaaaaa1')).body.data).toMatchObject({ rating: 'like', description: 'desc' });
    expect((await post('/api/youtube/rate', { id: 'aaaaaaaaaa1', rating: 'dislike' })).body.ok).toBe(true);
    expect(calls.some((c) => c === 'POST https://www.googleapis.com/youtube/v3/videos/rate?id=aaaaaaaaaa1&rating=dislike')).toBe(true);
    expect((await post('/api/youtube/rate', { id: 'aaaaaaaaaa1', rating: 'love' })).status).toBe(400);
    const cm = (await get('/api/youtube/comments?id=aaaaaaaaaa1')).body.data;
    expect(cm).toMatchObject({ next: 'p2', comments: [{ author: 'Аня', text: 'Класс', likes: 3, replies: 2 }] });
    // the daily quota is said in words
    expect((await get('/api/youtube/search?q=cats')).body.error).toBe('youtube_quota');
    expect((await get('/api/youtube/video?id=../etc')).body.error).toBe('bad_video');

    // the token survives a restart; Google revoking it asks to connect again
    await s2.close();
    refreshOk = false;
    const s3 = createServer({ ...env(), GOOGLE_CLIENT_ID: '', OWNER_EMAIL: '', DATA_DIR: d, PUBLIC_URL: 'https://tv.example.com' }, { fetch: fake });
    const g3 = (p: string) => request(s3.httpServer).get(p).set('Authorization', `Bearer ${admin}`);
    expect((await g3('/api/youtube/status')).body.data.connected).toBe(true);
    expect((await g3('/api/youtube/playlists')).body.error).toBe('youtube_reconnect');
    expect((await g3('/api/youtube/status')).body.data.connected).toBe(false);
    await s3.close();
    fs.rmSync(d, { recursive: true, force: true });
  });
});
