import { describe, it, expect, afterEach } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { Events, type Ack } from '@tvbox/shared';
import { DirectServer, verifyTicket } from './direct';
import { signDirectTicket } from '../../../backend/src/hub';

const hour = 3600_000;

describe('direct Wi-Fi link tickets', () => {
  it('the server signs, the TV checks: wrong key, tampering and expiry are refused', () => {
    const key = 'ab'.repeat(32);
    const t = { u: 'acc1', n: 'Вова', r: 'owner' as const, h: 'home1', x: Date.now() + hour };
    const ticket = signDirectTicket(key, t);
    expect(verifyTicket(key, ticket)).toMatchObject({ u: 'acc1', n: 'Вова', r: 'owner' });
    expect(verifyTicket('cd'.repeat(32), ticket)).toBeNull();
    const [body, sig] = ticket.split('.');
    const forged = Buffer.from(JSON.stringify({ ...t, r: 'owner', u: 'other' })).toString('base64url');
    expect(verifyTicket(key, `${forged}.${sig}`)).toBeNull();
    expect(verifyTicket(key, `${body}.`)).toBeNull();
    expect(verifyTicket(key, ticket, t.x + 1)).toBeNull();
    expect(verifyTicket(key, '')).toBeNull();
  });
});

describe('DirectServer', () => {
  let server: DirectServer | null = null;
  const clients: Socket[] = [];
  afterEach(async () => {
    clients.forEach((c) => c.disconnect());
    clients.length = 0;
    await server?.stop();
    server = null;
  });

  const connect = async (port: number) => {
    const c = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false });
    clients.push(c);
    await new Promise<void>((r, j) => {
      c.once('connect', () => r());
      c.once('connect_error', j);
    });
    return c;
  };
  const ask = (c: Socket, evt: string, data: unknown = {}) => new Promise<Ack<unknown>>((r) => c.timeout(3000).emit(evt, data, (err: Error | null, res: Ack<unknown>) => r(err ? { ok: false, error: 'timeout' } : res)));

  it('answers with the TV handlers, checks roles, pushes TV state, refuses strangers', async () => {
    const seen: Record<string, unknown>[] = [];
    const handlers: Record<string, (d: Record<string, unknown>) => Ack<unknown>> = {
      [Events.CONTROL]: (d) => (seen.push(d), { ok: true, data: 'played' }),
      [Events.TV_SETTINGS_UPDATE]: () => ({ ok: true }),
    };
    server = new DirectServer((e) => handlers[e]);
    const port = await server.start(0);
    expect(port).toBeGreaterThan(0);

    // no ticket / a bad one: nothing goes through
    const stranger = await connect(port);
    expect(await ask(stranger, Events.CONTROL, { type: 'PLAY_PAUSE' })).toMatchObject({ ok: false, error: 'unauthorized' });
    expect(await ask(stranger, Events.DIRECT_HELLO, { ticket: signDirectTicket('ee'.repeat(32), { u: 'x', n: 'x', r: 'owner', h: 'h', x: Date.now() + hour }) })).toMatchObject({ ok: false, error: 'bad_ticket' });

    // a guest of the home
    const guest = await connect(port);
    expect(await ask(guest, Events.DIRECT_HELLO, { ticket: signDirectTicket(server.key, { u: 'g1', n: 'Гость', r: 'guest', h: 'home1', x: Date.now() + hour }) })).toMatchObject({ ok: true });
    expect(await ask(guest, Events.CONTROL, { type: 'PLAY_PAUSE' })).toEqual({ ok: true, data: 'played' });
    expect(seen[0]).toMatchObject({ type: 'PLAY_PAUSE', _meta: { by: { id: 'g1', name: 'Гость', role: 'guest' }, direct: true } });
    expect(await ask(guest, Events.TV_SETTINGS_UPDATE, { lanDirect: false })).toMatchObject({ ok: false, error: 'forbidden' });
    // server-only events are not taken here
    expect(await ask(guest, Events.ADMIN_GET)).toMatchObject({ ok: false, error: 'not_direct' });
    // a newer phone: an event this TV doesn't know
    expect(await ask(guest, Events.ANDROID_GET)).toMatchObject({ ok: false, error: 'tv_outdated' });

    // dictator mode in the ticket
    const muted = await connect(port);
    await ask(muted, Events.DIRECT_HELLO, { ticket: signDirectTicket(server.key, { u: 'g2', n: 'Г2', r: 'guest', h: 'home1', d: true, x: Date.now() + hour }) });
    expect(await ask(muted, Events.CONTROL, { type: 'PLAY_PAUSE' })).toMatchObject({ ok: false, error: 'dictator_mode' });

    // the owner
    const owner = await connect(port);
    await ask(owner, Events.DIRECT_HELLO, { ticket: signDirectTicket(server.key, { u: 'o', n: 'Вова', r: 'owner', h: 'home1', x: Date.now() + hour }) });
    expect(await ask(owner, Events.TV_SETTINGS_UPDATE, { lanDirect: true })).toEqual({ ok: true });
    // the stranger is thrown out 50 ms after the bad ticket: here it may be still in or already gone
    expect([3, 4]).toContain(server.clients);

    // TV → phones that showed a ticket (not the stranger)
    const got = new Promise((r) => owner.once(Events.PLAYER_STATE, r));
    let strangerGot = false;
    stranger.on(Events.PLAYER_STATE, () => (strangerGot = true));
    server.broadcast(Events.PLAYER_STATE, { status: 'playing' });
    expect(await got).toEqual({ status: 'playing' });
    expect(strangerGot).toBe(false);
  });

  it('a ticket that runs out closes the link', async () => {
    server = new DirectServer(() => undefined);
    const port = await server.start(0);
    const c = await connect(port);
    const closed = new Promise<string>((r) => c.once('disconnect', r));
    expect(await ask(c, Events.DIRECT_HELLO, { ticket: signDirectTicket(server.key, { u: 'o', n: 'o', r: 'owner', h: 'h', x: Date.now() + 1200 }) })).toMatchObject({ ok: true });
    expect(await closed).toBe('io server disconnect');
  });
});
