import { extractYouTubeId, extractYouTubeList, type MusicTrack, type PartyInfo, type PlayRequest, type PlayerState } from '@tvbox/shared';

/**
 * Guest jukebox ("party mode"): what a guest without an account may send to the TV.
 * Only two things are accepted — a YouTube link or a track from the home's music search —
 * and both become a QUEUE_ADD. Guests can never skip, pause, delete or open anything else.
 */
export const PARTY_PER_GUEST = 5;
/** One guest (one browser) may add 3 songs within this window */
export const PARTY_ADD_WINDOW_MS = 20000;
export const PARTY_QUEUE_MAX = 60;

export function cleanGuestName(raw: unknown): string {
  const name = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return name || 'Гость';
}

/** The music track a guest picked: only known fields, as plain strings / numbers. */
function cleanTrack(t: unknown): MusicTrack | null {
  if (!t || typeof t !== 'object') return null;
  const r = t as Record<string, unknown>;
  const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const sourceId = str(r.sourceId, 80);
  const itemId = str(r.itemId, 120);
  const title = str(r.title);
  if (!sourceId || !itemId || !title || !/^[\w.:-]+$/.test(sourceId) || !/^[\w.:-]+$/.test(itemId)) return null;
  const n = (v: unknown) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : undefined);
  return {
    id: `${sourceId}:${itemId}`,
    sourceId,
    itemId,
    title,
    artist: str(r.artist),
    album: str(r.album),
    albumId: str(r.albumId, 120),
    duration: n(r.duration),
    cover: str(r.cover, 400),
    trackNo: n(r.trackNo),
  };
}

export type PartyRequestResult = { ok: true; request: PlayRequest; title: string } | { ok: false; error: string };

export function partyRequest(body: unknown): PartyRequestResult {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.track !== undefined) {
    const track = cleanTrack(b.track);
    if (!track) return { ok: false, error: 'bad_track' };
    return { ok: true, request: { source: 'music', track, title: track.title }, title: [track.artist, track.title].filter(Boolean).join(' — ') };
  }
  const url = typeof b.url === 'string' ? b.url.trim().slice(0, 500) : '';
  if (!url) return { ok: false, error: 'empty' };
  const id = extractYouTubeId(url);
  // a whole playlist from one guest would take over the party: just its first video
  if (!id) return { ok: false, error: extractYouTubeList(url) ? 'playlist_not_allowed' : 'youtube_only' };
  return { ok: true, request: { source: 'youtube', url: `https://www.youtube.com/watch?v=${id}` }, title: 'YouTube' };
}

/** How many of the queued items this guest added. */
export function guestQueued(player: PlayerState, by: string): number {
  return player.queue.filter((q) => q.by === by).length;
}

/** What the guest page shows: titles only — never paths, ids of the TV PC or account names. */
export function partyInfo(homeName: string, tvOnline: boolean, player: PlayerState, music: boolean): PartyInfo {
  const playing = player.source !== 'none' && player.status !== 'idle' && player.source !== 'webrtc';
  const poster = player.poster && /^https:\/\//.test(player.poster) ? player.poster : undefined;
  return {
    homeName,
    tvOnline,
    nowPlaying: playing
      ? { title: player.title, subtitle: player.source === 'music' ? [player.artist, player.album].filter(Boolean).join(' — ') : player.subtitle, poster, source: player.source, status: player.status }
      : null,
    queue: player.queue.slice(0, 50).map((q) => ({ id: q.id, title: q.title, by: q.by })),
    music,
  };
}

/** A tiny in-memory throttle: key -> last time. */
export class Throttle {
  private last = new Map<string, number>();
  constructor(private readonly intervalMs: number) {}
  /** ms to wait, 0 when allowed (and then it counts) */
  hit(key: string, now = Date.now()): number {
    const prev = this.last.get(key) ?? 0;
    const wait = prev + this.intervalMs - now;
    if (wait > 0) return wait;
    this.last.set(key, now);
    if (this.last.size > 5000) {
      for (const [k, t] of this.last) if (t + this.intervalMs < now) this.last.delete(k);
    }
    return 0;
  }
}
