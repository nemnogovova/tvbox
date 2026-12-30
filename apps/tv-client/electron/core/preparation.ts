import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { mediaKindOfFile, type TorrentFileInfo } from '@tvbox/shared';
import type { TorrentEngine } from './torrents';
import type { TvDatabase } from './db';
import { ffmpegPath, probe } from './ffmpeg';
import { pictureComplete } from './mp4-tracks';

interface Job {
  id: string;
  index: number;
  source: string;
  length: number;
  state: NonNullable<TorrentFileInfo['preparation']>;
  stamp?: number;
  percent?: number;
}

export class PreparationQueue {
  private jobs = new Map<string, Job>();
  private active?: Job;
  private child?: ChildProcess;
  private timer?: NodeJS.Timeout;
  constructor(private db: TvDatabase, private engine: TorrentEngine, private dir: string, private changed: () => void) {}

  private output(j: Job) {
    return path.join(this.dir, j.id + '-' + j.index + '.mp4');
  }

  private sameSource(j: Job) {
    const stat = fs.statSync(j.source, { throwIfNoEntry: false });
    return !!stat && stat.size === j.length && stat.mtimeMs === j.stamp;
  }

  private valid(j: Job) {
    return this.sameSource(j) && fs.existsSync(this.output(j));
  }

  lookup(source: string) {
    for (const j of this.jobs.values()) {
      if (j.source === source && j.state === 'ready' && this.valid(j)) return this.output(j);
    }
  }

  status(id: string, index: number) {
    const j = this.jobs.get(id + ':' + index);
    return j && { preparation: j.state, preparedPercent: j.percent };
  }

  private save() {
    this.db.setJson('video-preparation', [...this.jobs.values()]);
    this.changed();
  }

  start() {
    for (const j of this.db.getJson<Job[]>('video-preparation') || []) {
      if (!this.engine.has(j.id) || !/^[a-f0-9]{40}$/i.test(j.id)) continue;
      if (j.state === 'encoding' || j.state === 'queued') j.state = 'waiting';
      if (j.state === 'ready') {
        if (!this.sameSource(j)) j.state = 'failed';
        // copies made before 3.4.4 could lose the picture halfway: make them again
        else if (!pictureComplete(this.output(j))) j.state = 'waiting';
      }
      this.jobs.set(j.id + ':' + j.index, j);
    }
    this.timer = setInterval(() => this.tick(), 2000);
  }

  stop() {
    clearInterval(this.timer);
    this.active = undefined;
    this.child?.kill();
  }

  set(id: string, enable: boolean) {
    if (!/^[a-f0-9]{40}$/i.test(id)) return;
    if (!enable) {
      for (const [key, j] of this.jobs) {
        if (j.id !== id) continue;
        this.jobs.delete(key);
        if (this.active === j) {
          this.active = undefined;
          this.child?.kill();
        }
        for (const file of [this.output(j), this.output(j) + '.part']) {
          fs.rm(file, { force: true }, () => undefined);
        }
      }
    } else {
      const torrent = this.engine.list().find(t => t.id === id);
      for (const f of torrent?.files || []) {
        const key = id + ':' + f.index;
        const existing = this.jobs.get(key);
        if (existing && existing.state !== 'failed') continue;
        const source = this.engine.filePath(id, f.index);
        if (source && mediaKindOfFile(f.name) === 'video') {
          this.jobs.set(key, { id, index: f.index, source, length: f.length, state: 'waiting' });
        }
      }
    }
    this.save();
    this.tick();
  }

  private tick() {
    for (const j of this.jobs.values()) {
      if (j.state === 'waiting' && this.engine.isComplete(j.id, j.index)) {
        j.state = 'queued';
        this.changed();
      }
      if (!this.active && j.state === 'queued') {
        this.active = j;
        void this.encode(j);
      }
    }
  }

  private async encode(j: Job) {
    const dest = this.output(j);
    let diskCheck: NodeJS.Timeout | undefined;
    const tmp = dest + '.part';
    j.state = 'encoding';
    this.changed();
    try {
      const bin = ffmpegPath();
      const stat = fs.statSync(j.source);
      if (!bin || stat.size !== j.length) throw Error('Missing encoder or incomplete file');
      j.stamp = stat.mtimeMs;
      fs.mkdirSync(this.dir, { recursive: true });
      // Keep room for the ongoing torrent download and the OS.
      const lowSpace = () => {
        const disk = fs.statfsSync(this.dir);
        return disk.bavail * disk.bsize < 1024 ** 3;
      };
      if (lowSpace()) throw Error('Less than 1 GiB free');
      const duration = (await probe(j.source))?.duration;
      if (this.active !== j) return;
      await new Promise<void>((resolve, reject) => {
        const child = this.child = spawn(bin, [
          // no -xerror: one damaged frame would end the picture there while the sound goes on to the end
          '-nostdin', '-y', '-threads', '2', '-i', j.source,
          '-map', '0:V:0', '-map', '0:a?', '-vf',
          'scale=w=min(1920\\,iw):h=min(1080\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
          '-c:v', 'libx264', '-threads:v', '3', '-preset', 'veryfast', '-crf', '21',
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-b:a', '160k',
          '-progress', 'pipe:1', '-f', 'mp4', tmp,
        ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        diskCheck = setInterval(() => {
          try {
            if (lowSpace()) child.kill();
          } catch {
            child.kill();
          }
        }, 3000);
        child.stdout.on('data', data => {
          const time = /out_time_us=(\d+)/.exec(String(data));
          if (!duration || !time || this.active !== j) return;
          const pct = Math.min(99, Math.floor(Number(time[1]) / duration / 10000));
          if (pct !== j.percent) {
            j.percent = pct;
            this.changed();
          }
        });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(Error('FFmpeg exit ' + code)));
      });
      if (this.active !== j) return;
      if (fs.statSync(j.source).mtimeMs !== j.stamp) throw Error('Source changed');
      if (!pictureComplete(tmp)) throw Error('The picture is shorter than the sound');
      fs.renameSync(tmp, dest);
      j.state = 'ready';
    } catch (error) {
      if (this.active === j) {
        console.warn('[prepare]', error);
        j.state = 'failed';
      }
    } finally {
      clearInterval(diskCheck);
      if (j.state !== 'ready') fs.rm(tmp, { force: true }, () => undefined);
      if (this.active === j) {
        this.active = undefined;
        this.child = undefined;
        this.save();
      }
    }
  }
}
