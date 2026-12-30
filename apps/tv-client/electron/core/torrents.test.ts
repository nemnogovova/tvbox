import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import dgram from 'node:dgram';
import net from 'node:net';
import { TorrentEngine, listenWithoutUtp } from './torrents';
import type { TvDatabase } from './db';

const collect = (s: Readable) =>
  new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = [];
    s.on('data', (d: Buffer) => parts.push(Buffer.from(d)));
    s.on('end', () => resolve(Buffer.concat(parts)));
    s.on('error', reject);
  });

/** An engine with one fake torrent: 10 pieces of 16 bytes, the first `have` pieces on disk. */
function engineWith(have: number, done = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-tor-'));
  const data = Buffer.from(Array.from({ length: 160 }, (_, i) => i));
  // only the downloaded pieces are real on disk; the rest is still zeros
  const disk = Buffer.alloc(160);
  data.copy(disk, 0, 0, have * 16);
  fs.writeFileSync(path.join(dir, 'ep.mkv'), disk);
  const swarmFrom: number[] = [];
  const file = {
    name: 'ep.mkv',
    path: 'ep.mkv',
    length: 160,
    offset: 0,
    downloaded: have * 16,
    progress: have / 10,
    done,
    select: () => undefined,
    deselect: () => undefined,
    createReadStream: ({ start = 0, end = 159 } = {}) => {
      swarmFrom.push(start);
      return Readable.from([data.subarray(start, end + 1)]);
    },
  };
  const torrent = { path: dir, files: [file], pieceLength: 16, ready: true, destroyed: false, bitfield: { get: (i: number) => i < have } };
  const engine = new TorrentEngine({} as TvDatabase, () => dir);
  (engine as unknown as { entries: Map<string, unknown> }).entries.set('t', {
    id: 't',
    row: { done },
    torrent,
    files: [{ index: 0, name: 'ep.mkv', path: 'ep.mkv', length: 160 }],
    streams: 0,
    pendingDestroy: false,
  });
  return { engine, data, swarmFrom };
}

describe('adding a release that is already here', () => {
  const HASH = '07a3eb2cc52d84d4807f6056b26a917f07280609';
  const setup = (live: boolean, done: boolean) => {
    const { engine } = engineWith(10, done);
    const entries = (engine as unknown as { entries: Map<string, Record<string, unknown>> }).entries;
    const e = entries.get('t')!;
    entries.clear();
    entries.set(HASH, Object.assign(e, { id: HASH, torrent: live ? e.torrent : null, row: { done, savePath: (e.torrent as { path: string }).path } }));
    (engine as unknown as { ensureClient: () => never }).ensureClient = () => {
      throw new Error('started over');
    };
    const played: unknown[] = [];
    engine.on('autoplay', (...a: unknown[]) => played.push(a));
    return { engine, entry: e, played };
  };
  const magnet = `magnet:?xt=urn:btih:${HASH.toUpperCase()}&dn=x`;

  it('finished: stays finished, plays at once', async () => {
    const { engine, entry, played } = setup(false, true);
    expect(await engine.add({ magnet })).toEqual({ id: HASH, existing: 'done' });
    expect((entry.row as { done: boolean }).done).toBe(true);
    expect(played).toEqual([]);
    await engine.add({ magnet }, { autoplay: true });
    expect(played).toEqual([[HASH, 0]]);
  });

  it('still downloading: no duplicate error', async () => {
    const { engine } = setup(true, false);
    expect(await engine.add({ magnet })).toEqual({ id: HASH, existing: 'active' });
  });

  it('finished but its files were deleted: downloads again', async () => {
    const { engine, entry } = setup(false, true);
    fs.rmSync(path.join((entry.row as { savePath: string }).savePath, 'ep.mkv'));
    await expect(engine.add({ magnet })).rejects.toThrow('started over');
  });
});

describe('download folder changed after a torrent was added', () => {
  const again = async (keepFile: boolean) => {
    const HASH = '07a3eb2cc52d84d4807f6056b26a917f07280609';
    const { engine } = engineWith(10, true);
    const x = engine as unknown as { entries: Map<string, Record<string, unknown>>; getDownloadDir: () => string; ensureClient: () => unknown; db: unknown; attach: () => void };
    const e = x.entries.get('t')!;
    const old = (e.torrent as { path: string }).path;
    x.entries.clear();
    const row = { id: HASH, done: false, savePath: old };
    x.entries.set(HASH, Object.assign(e, { id: HASH, torrent: null, row }));
    if (!keepFile) fs.rmSync(path.join(old, 'ep.mkv'));
    x.getDownloadDir = () => 'D:/new';
    x.db = { upsertTorrent: () => undefined };
    x.attach = () => undefined;
    let used = '';
    x.ensureClient = () => ({
      add: (_s: unknown, o: { path: string }) => {
        used = o.path;
        return { infoHash: HASH, on: () => undefined, removeListener: () => undefined, once: (ev: string, cb: () => void) => void (ev === 'infoHash' && queueMicrotask(cb)) };
      },
    });
    await engine.add({ magnet: `magnet:?xt=urn:btih:${HASH}` });
    return { used, saved: row.savePath, old };
  };

  it('continues where the files are', async () => {
    const r = await again(true);
    expect(r.used).toBe(r.old);
    expect(r.saved).toBe(r.old);
  });

  it('uses the new folder when the old files are gone', async () => {
    const r = await again(false);
    expect(r.used).toBe('D:/new');
    expect(r.saved).toBe('D:/new');
  });
});

describe('torrent port', () => {
  it('starts when another program holds the UDP port', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const WebTorrent = require('webtorrent');
    // free for TCP, taken for UDP (or closed by Windows, which reserves whole ranges: the same failure)
    const tcp = net.createServer();
    const port = await new Promise<number>((r) => tcp.listen(0, () => r((tcp.address() as net.AddressInfo).port)));
    await new Promise((r) => tcp.close(r));
    const udp = dgram.createSocket('udp4');
    await new Promise<void>((r) => udp.once('error', () => r()).bind(port, '0.0.0.0', () => r()));
    const client = new WebTorrent({ torrentPort: port, dht: false, lsd: false, tracker: false });
    let error: unknown;
    client.on('error', (e: unknown) => (error = e));
    listenWithoutUtp(client);
    const until = Date.now() + 10000;
    while (!client.listening && !client.destroyed && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    const { listening, utp } = client;
    if (!client.destroyed) await new Promise((r) => client.destroy(r));
    udp.close();
    expect({ listening, utp, error }).toEqual({ listening: true, utp: false, error: undefined });
  }, 30000);
});

describe('reading torrent files', () => {
  it('reads the downloaded part from disk and only the rest from the swarm', async () => {
    const { engine, data, swarmFrom } = engineWith(6);
    expect(engine.firstMissingByte('t', 0, 0, 159)).toBe(96);
    const out = await collect(engine.createReadStream('t', 0, 10, 159)!);
    expect(out.equals(data.subarray(10, 160))).toBe(true);
    expect(swarmFrom).toEqual([96]);
  });

  it('a range that is fully downloaded never touches the swarm', async () => {
    const { engine, data, swarmFrom } = engineWith(6);
    const out = await collect(engine.createReadStream('t', 0, 0, 80)!);
    expect(out.equals(data.subarray(0, 81))).toBe(true);
    expect(swarmFrom).toEqual([]);
  });

  it('a range starting at a missing piece goes to the swarm', async () => {
    const { engine, data, swarmFrom } = engineWith(2);
    const out = await collect(engine.createReadStream('t', 0, 40, 100)!);
    expect(out.equals(data.subarray(40, 101))).toBe(true);
    expect(swarmFrom).toEqual([40]);
  });
});
