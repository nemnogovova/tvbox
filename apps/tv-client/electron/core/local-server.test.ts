import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { io } from 'socket.io-client';
import { Events } from '@tvbox/shared';
import { lanAddress, startLocalServer } from './local-server';

describe('home network address', () => {
  it('prefers Wi-Fi / Ethernet over VPNs, VMs and WSL', () => {
    expect(
      lanAddress([
        { name: 'vEthernet (WSL)', address: '172.20.0.1' },
        { name: 'VirtualBox Host-Only Network', address: '192.168.56.1' },
        { name: 'Ethernet', address: '10.0.0.5' },
        { name: 'Wi-Fi', address: '192.168.1.40' },
      ]),
    ).toBe('192.168.1.40');
    expect(lanAddress([{ name: 'eth0', address: '10.1.2.3' }, { name: 'docker0', address: '172.17.0.1' }])).toBe('10.1.2.3');
    // a public address or only virtual adapters: nothing a phone could reach
    expect(lanAddress([{ name: 'Ethernet', address: '85.1.2.3' }, { name: 'Tailscale', address: '100.64.0.1' }])).toBeNull();
    expect(lanAddress([])).toBeNull();
  });
});

describe('built-in server', () => {
  it('serves accounts and pairing to the home network, without the internet', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-local-'));
    const srv = await startLocalServer({ dataDir: dir, port: 0, nics: [{ name: 'Wi-Fi', address: '192.168.1.40' }] });
    try {
      const port = new URL(srv.url).port;
      expect(srv.publicUrl).toBe(`http://192.168.1.40:${port}`);
      const cfg = (await (await fetch(`${srv.url}/api/config`)).json()) as { publicUrl: string; googleClientId: string };
      expect(cfg.publicUrl).toBe(srv.publicUrl);
      expect(cfg.googleClientId).toBe('');
      // the first account on a fresh TV is its owner
      const reg = await fetch(`${srv.url}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'papa', password: 'secret-123', name: 'Папа' }),
      });
      const body = (await reg.json()) as { ok: boolean; token?: string; error?: string };
      expect(body).toMatchObject({ ok: true });
      expect(body.token).toBeTruthy();
      // the TV asks for a link code; the QR points to the home network address
      const tv = io(srv.url, { transports: ['websocket'] });
      const link = await new Promise<{ ok: boolean; url?: string; code?: string }>((resolve) => tv.emit(Events.LINK_START, { kind: 'tv', name: 'Зал' }, resolve));
      expect(link.ok).toBe(true);
      expect(link.url).toBe(`${srv.publicUrl}/link/${link.code}`);
      // the phone approves it: the TV gets its token
      const done = new Promise<{ token?: string }>((resolve) => tv.once(Events.LINK_DONE, resolve));
      const phone = io(srv.url, { transports: ['websocket'] });
      const auth = await new Promise<{ ok: boolean }>((resolve) => phone.emit(Events.AUTH, { token: body.token }, resolve));
      expect(auth.ok).toBe(true);
      const approved = await new Promise<{ ok: boolean; error?: string }>((resolve) => phone.emit(Events.LINK_APPROVE, { code: link.code }, resolve));
      expect(approved).toMatchObject({ ok: true });
      expect((await done).token).toBeTruthy();
      tv.close();
      phone.close();
    } finally {
      await srv.close();
    }
  }, 20_000);

  it('a busy port is not fatal: the next one is taken', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-local-'));
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, r));
    const busy = (blocker.address() as net.AddressInfo).port;
    const srv = await startLocalServer({ dataDir: dir, port: busy, nics: [] });
    try {
      expect(Number(new URL(srv.url).port)).not.toBe(busy);
      // no home network found: still usable on this computer
      expect(srv.publicUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);
    } finally {
      await srv.close();
      blocker.close();
    }
  }, 20_000);
});
