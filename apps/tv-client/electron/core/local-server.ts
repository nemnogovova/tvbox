import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type TvboxServer } from '../../../backend/src/server';

/** serverUrl value that means "no internet server: the TV is the server for its home network" */
export const LOCAL_SERVER = 'local';
export const LOCAL_PORT = 8766;

export interface Nic {
  name: string;
  address: string;
}

/** Adapters a phone in the same flat can not reach: VPNs, virtual machines, WSL, Docker. */
const VIRTUAL = /(vethernet|virtualbox|vmware|vbox|hyper-v|wsl|docker|br-|veth|tailscale|zerotier|hamachi|wireguard|tun|tap|utun|loopback|bluetooth)/i;

const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

/** The address of this computer in the home network; Wi-Fi / Ethernet first. */
export function lanAddress(nics: Nic[]): string | null {
  const ok = nics.filter((n) => isPrivate(n.address) && !VIRTUAL.test(n.name));
  const score = (n: Nic) => (/wi-?fi|wlan|wireless|беспровод/i.test(n.name) ? 0 : /eth|en\d|ethernet|подключение по локальной/i.test(n.name) ? 1 : 2) * 10 + (n.address.startsWith('192.168.') ? 0 : 1);
  ok.sort((a, b) => score(a) - score(b));
  return ok[0]?.address ?? null;
}

export function systemNics(): Nic[] {
  // a fixed address (tests, or a PC with an unusual network setup)
  const out: Nic[] = process.env.TVBOX_LAN_IP ? [{ name: 'Wi-Fi', address: process.env.TVBOX_LAN_IP }] : [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

/** The phone remote shipped with the TV app (resources/remote), or the repo build while developing. */
export function remoteDir(): string | null {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'remote') : '',
    path.resolve(__dirname, '..', '..', 'remote-client', 'dist'),
    path.resolve(__dirname, '..', '..', '..', 'remote-client', 'dist'),
  ].filter(Boolean);
  return candidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) ?? null;
}

export interface LocalServer {
  /** where this TV itself connects */
  url: string;
  /** what goes into the QR code for phones */
  publicUrl: string;
  close(): Promise<void>;
}

/**
 * The same server that runs on the VPS, inside the TV app: accounts, homes, pairing and the remote
 * itself are served from this computer, so a flat without internet (or without the VPS) still works.
 * The first account created on it becomes its owner; later ones wait for approval as usual.
 */
export async function startLocalServer(opts: { dataDir: string; port?: number; nics?: Nic[] }): Promise<LocalServer> {
  const ip = lanAddress(opts.nics ?? systemNics());
  const staticDir = remoteDir();
  let lastError: unknown;
  for (const port of [opts.port ?? LOCAL_PORT, (opts.port ?? LOCAL_PORT) + 1, (opts.port ?? LOCAL_PORT) + 2, 0]) {
    let server: TvboxServer | null = null;
    try {
      server = createServer(
        {
          PORT: String(port),
          DATA_DIR: opts.dataDir,
          STATIC_DIR: staticDir || path.join(opts.dataDir, 'no-remote'),
          // filled in after listen() when the port is chosen by the OS
          PUBLIC_URL: `http://${ip || '127.0.0.1'}:${port}`,
        },
        // no Google sign-in without the internet: login and password only
        { verifyGoogle: async () => null },
      );
      const real = await server.listen(port);
      server.config.publicUrl = `http://${ip || '127.0.0.1'}:${real}`;
      const s = server;
      return {
        url: `http://127.0.0.1:${real}`,
        publicUrl: s.config.publicUrl,
        close: async () => {
          await s.close();
          await new Promise<void>((r) => s.httpServer.close(() => r()));
        },
      };
    } catch (e) {
      lastError = e;
      try {
        await server?.close();
      } catch {
        // ignore
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('local_server_failed');
}
