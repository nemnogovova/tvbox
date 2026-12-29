import crypto from 'node:crypto';
import http from 'node:http';
import { Server, type Socket } from 'socket.io';
import { Events, TV_REQUEST_EVENTS, TV_STREAM_EVENTS, canPerformEvent, type Ack, type Role } from '@tvbox/shared';

/**
 * Local-first link (#17): a phone on the same Wi-Fi talks to the TV directly, not through the
 * internet server. The server is still who decides *who* may: it signs a short ticket with a key
 * this TV gave it (DIRECT_OFFER), the phone shows the ticket here, the TV checks the signature.
 * So nothing about accounts lives on the TV, and when the internet drops, the remote keeps working.
 */

export interface DirectTicket {
  /** account id, name, role, home */
  u: string;
  n: string;
  r: Role;
  h: string;
  /** dictator mode of the home when the ticket was issued */
  d?: boolean;
  /** expires, ms */
  x: number;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signTicket(key: string, t: DirectTicket): string {
  const body = b64(JSON.stringify(t));
  return `${body}.${b64(crypto.createHmac('sha256', key).update(body).digest())}`;
}

export function verifyTicket(key: string, ticket: string, now = Date.now()): DirectTicket | null {
  const [body, sig] = String(ticket || '').split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', key).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as DirectTicket;
    if (!t || typeof t.u !== 'string' || typeof t.x !== 'number' || t.x < now) return null;
    return t;
  } catch {
    return null;
  }
}

type Handler = (data: Record<string, unknown>) => Promise<Ack<unknown>> | Ack<unknown>;

export const DIRECT_PORT = 8767;
const ALLOWED = new Set<string>([...TV_REQUEST_EVENTS, ...TV_STREAM_EVENTS]);

export class DirectServer {
  /** a fresh key every start: tickets of an earlier run stop working */
  readonly instance = crypto.randomBytes(24).toString('hex');
  lan = false;
  private secret = crypto.randomBytes(32).toString('hex');
  get key() { return this.secret; }

  revoke() {
    this.secret = crypto.randomBytes(32).toString('hex');
    this.io?.disconnectSockets(true);
  }
  private io: Server | null = null;
  private http: http.Server | null = null;
  port = 0;

  constructor(
    private readonly handler: (event: string) => Handler | undefined,
    private readonly log: (m: string) => void = () => undefined,
  ) {}

  get running(): boolean {
    return !!this.io;
  }

  get clients(): number {
    return this.io ? this.io.of('/').sockets.size : 0;
  }

  async start(port = DIRECT_PORT, lan = false, webOrigin?: string): Promise<number> {
    if (this.io) return this.port;
    for (const p of [port, port + 1, port + 2, 0]) {
      const server = http.createServer((_req, res) => {
        res.writeHead(404).end();
      });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(p, lan ? '0.0.0.0' : '127.0.0.1', () => resolve());
        });
      } catch {
        server.close();
        continue;
      }
      this.lan = lan;
      this.http = server;
      this.port = (server.address() as { port: number }).port;
      // The browser-only listener also checks the TV server origin. LAN clients may use the native app.
      this.io = new Server(server, {
        allowRequest: (req, done) => done(null, lan || !webOrigin || req.headers.origin === webOrigin),
        cors: { origin: lan || !webOrigin ? true : webOrigin }, maxHttpBufferSize: 4e6, pingInterval: 10000, pingTimeout: 8000 });
      this.io.on('connection', (s) => this.attach(s));
      this.log(`[direct] listening on ${this.port}`);
      return this.port;
    }
    throw new Error('no free port');
  }

  private attach(s: Socket): void {
    s.emit(Events.DIRECT_INSTANCE, this.instance);
    let expiry: NodeJS.Timeout | undefined;
    let who: DirectTicket | null = null;
    const hello = setTimeout(() => !who && s.disconnect(true), 5000);
    s.once('disconnect', () => { clearTimeout(hello); clearTimeout(expiry); });
    s.on(Events.DIRECT_HELLO, (p: { ticket?: string }, ack?: (r: Ack<unknown>) => void) => {
      who = verifyTicket(this.key, String(p?.ticket || ''));
      clearTimeout(hello);
      if (typeof ack === 'function') ack(who ? { ok: true, data: { port: this.port } } : { ok: false, error: 'bad_ticket' });
      if (!who) setTimeout(() => s.disconnect(true), 50);
      else {
        s.join('remotes');
        // the ticket runs out: the phone asks the server for a new one and comes back
        clearTimeout(expiry);
        expiry = setTimeout(() => s.disconnect(true), Math.max(1, who.x - Date.now()));
      }
    });
    s.onAny((event: string, data: unknown, ...rest: unknown[]) => {
      if (event === Events.DIRECT_HELLO) return;
      const ack = [data, ...rest].reverse().find((a) => typeof a === 'function') as ((r: Ack<unknown>) => void) | undefined;
      const answer = (r: Ack<unknown>) => typeof ack === 'function' && ack(r);
      if (!who || who.x <= Date.now()) return answer({ ok: false, error: 'unauthorized' });
      if (!ALLOWED.has(event)) return answer({ ok: false, error: 'not_direct' });
      if (!canPerformEvent(who.r, event, !!who.d)) return answer({ ok: false, error: who.r === 'guest' && who.d ? 'dictator_mode' : 'forbidden' });
      const h = this.handler(event);
      if (!h) return answer({ ok: false, error: 'tv_outdated' });
      const body = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
      const meta = { by: { id: who.u, name: who.n, email: '', role: who.r }, direct: true };
      void Promise.resolve()
        .then(() => h({ ...body, _meta: meta }))
        .catch((e: Error) => ({ ok: false, error: e.message || 'error' }) as Ack<unknown>)
        .then(answer);
    });
  }

  /** TV → phones on the Wi-Fi (the same events also go to the server for everybody else). */
  broadcast(event: string, data: unknown): void {
    this.io?.to('remotes').emit(event, data);
  }

  async stop(): Promise<void> {
    const io = this.io;
    this.io = null;
    if (io) await new Promise<void>((r) => io.close(() => r()));
    this.http?.close();
    this.http = null;
    this.port = 0;
  }
}
