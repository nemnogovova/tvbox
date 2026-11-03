import crypto from 'node:crypto';
import { SPONSOR_CATEGORIES, normalizeSegments, type SkipSegment } from '@tvbox/shared';

const API = 'https://sponsor.ajay.app/api/skipSegments';
const CACHE_MS = 30 * 60 * 1000;
const CACHE_MAX = 300;

type FetchFn = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Segments of the community database SponsorBlock for a YouTube video.
 * Private by design: only the first 4 characters of the video id's SHA-256 are sent, the
 * server answers with every video under that prefix and the match is picked here — the
 * database never learns what is being watched.
 */
export class SponsorBlock {
  private cache = new Map<string, { at: number; segments: SkipSegment[] }>();
  private inflight = new Map<string, Promise<SkipSegment[]>>();

  constructor(private readonly fetchFn: FetchFn = fetch as unknown as FetchFn) {}

  static prefix(videoId: string): string {
    return crypto.createHash('sha256').update(videoId).digest('hex').slice(0, 4);
  }

  /** Cached segments (no request); undefined — not known yet. */
  peek(videoId: string): SkipSegment[] | undefined {
    const c = this.cache.get(videoId);
    return c && Date.now() - c.at < CACHE_MS ? c.segments : undefined;
  }

  async segments(videoId: string): Promise<SkipSegment[]> {
    if (!/^[\w-]{6,20}$/.test(videoId)) return [];
    const hit = this.peek(videoId);
    if (hit) return hit;
    const running = this.inflight.get(videoId);
    if (running) return running;
    const p = this.load(videoId).finally(() => this.inflight.delete(videoId));
    this.inflight.set(videoId, p);
    return p;
  }

  private async load(videoId: string): Promise<SkipSegment[]> {
    const url = `${API}/${SponsorBlock.prefix(videoId)}?categories=${encodeURIComponent(JSON.stringify(SPONSOR_CATEGORIES))}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    let segments: SkipSegment[] = [];
    let remember = true;
    try {
      const res = await this.fetchFn(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (res.ok) {
        const list = (await res.json()) as unknown;
        const entry = Array.isArray(list) ? list.find((x) => x && typeof x === 'object' && (x as { videoID?: string }).videoID === videoId) : null;
        const e = entry as { segments?: unknown; videoDuration?: number } | null;
        const duration = Array.isArray(e?.segments) ? Number((e!.segments as { videoDuration?: number }[])[0]?.videoDuration) || 0 : 0;
        segments = normalizeSegments(e?.segments, duration);
      } else if (res.status !== 404) {
        // 404 = no segments for this prefix; anything else is an outage: ask again next time
        remember = false;
      }
    } catch {
      remember = false;
    } finally {
      clearTimeout(timer);
    }
    if (remember) {
      if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(videoId, { at: Date.now(), segments });
    }
    return segments;
  }
}
