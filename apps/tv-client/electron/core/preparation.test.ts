import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PreparationQueue } from './preparation';
import { ffmpegPath, probe } from './ffmpeg';
import type { TvDatabase } from './db';
import type { TorrentEngine } from './torrents';

it.skipIf(!ffmpegPath())('waits for a complete episode, publishes a playable copy and keeps the source', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvprep-'));
  const source = path.join(dir, 'episode.mkv');
  const id = 'a'.repeat(40);
  let complete = false;
  const engine = {
    list: () => [{ id, files: [{ index: 0, name: 'episode.mkv', length: fs.statSync(source).size }] }],
    filePath: () => source, isComplete: () => complete, has: () => true,
  } as unknown as TorrentEngine;
  let saved: unknown;
  const db = { getJson: () => saved, setJson: (_: string, value: unknown) => { saved = structuredClone(value); } } as TvDatabase;
  const queue = new PreparationQueue(db, engine, dir, () => {});
  try {
    execFileSync(ffmpegPath()!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=320x180',
      '-f', 'lavfi', '-i', 'anullsrc', '-t', '0.5', '-c:v', 'mpeg4', '-c:a', 'ac3', source]);
    queue.start();
    queue.set(id, true);
    expect(queue.status(id, 0)?.preparation).toBe('waiting');
    complete = true;
    await vi.waitFor(() => expect(queue.status(id, 0)?.preparation).toBe('ready'), { timeout: 10000 });
    const output = queue.lookup(source)!;
    const info = await probe(output);
    expect(info?.video[0].codec).toBe('h264');
    expect(info?.audio[0].codec).toBe('aac');
    queue.stop();
    queue.start();
    expect(queue.lookup(source)).toBe(output);
    queue.set(id, false);
    await vi.waitFor(() => expect(fs.existsSync(output)).toBe(false));
    expect(fs.existsSync(source)).toBe(true);
  } finally {
    queue.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
