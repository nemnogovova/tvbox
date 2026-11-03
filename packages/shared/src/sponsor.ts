/**
 * Ads the author cut into the video itself (sponsor reads, "subscribe" reminders…). YouTube's
 * own ads are removed by the TV client; these are part of the video, so they are skipped with
 * the open community database SponsorBlock (sponsor.ajay.app): segments with start / end times.
 */
export type SponsorCategory = 'sponsor' | 'selfpromo' | 'interaction' | 'intro' | 'outro' | 'preview' | 'filler' | 'music_offtopic';

/** off — never; button — the remote and the TV offer "Skip"; auto — skipped by itself */
export type SponsorSkipMode = 'off' | 'button' | 'auto';

export const DEFAULT_SPONSOR_SKIP: SponsorSkipMode = 'button';

/** What counts as an ad: paid promotion, the author's own merch, "like & subscribe" breaks. */
export const SPONSOR_CATEGORIES: SponsorCategory[] = ['sponsor', 'selfpromo', 'interaction'];

export const SPONSOR_LABELS: Record<SponsorCategory, string> = {
  sponsor: 'Реклама в ролике',
  selfpromo: 'Самореклама автора',
  interaction: 'Просьба подписаться',
  intro: 'Заставка',
  outro: 'Концовка',
  preview: 'Анонс',
  filler: 'Отступление',
  music_offtopic: 'Не музыка',
};

export interface SkipSegment {
  start: number;
  end: number;
  category: SponsorCategory;
}

/** Shorter segments are not worth a button. */
const MIN_LENGTH = 1.5;
/** Near its end a segment is not offered any more (the skip would land almost where we are). */
const TAIL = 0.7;

/**
 * Clean SponsorBlock data: only skip segments of known categories, sorted, overlapping or
 * touching ones merged (a sponsor read followed by "subscribe" is one break, one button).
 */
export function normalizeSegments(raw: unknown, duration = 0): SkipSegment[] {
  if (!Array.isArray(raw)) return [];
  const list: SkipSegment[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const r = x as { segment?: unknown; category?: unknown; actionType?: unknown };
    if (r.actionType !== undefined && r.actionType !== 'skip') continue;
    const cat = String(r.category) as SponsorCategory;
    if (!(cat in SPONSOR_LABELS)) continue;
    if (!Array.isArray(r.segment) || r.segment.length < 2) continue;
    let start = Number(r.segment[0]);
    let end = Number(r.segment[1]);
    if (!isFinite(start) || !isFinite(end)) continue;
    start = Math.max(0, start);
    if (duration > 0) end = Math.min(end, duration);
    if (end - start < MIN_LENGTH) continue;
    list.push({ start, end, category: cat });
  }
  list.sort((a, b) => a.start - b.start);
  const merged: SkipSegment[] = [];
  for (const s of list) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end + 1) {
      if (s.end > last.end) {
        // the longer part names the break
        if (s.end - s.start > last.end - last.start) last.category = s.category;
        last.end = s.end;
      }
    } else merged.push({ ...s });
  }
  return merged;
}

/** The segment playing at `t`, if any. */
export function activeSegment(segments: SkipSegment[], t: number): SkipSegment | null {
  for (const s of segments) {
    if (t >= s.start - 0.25 && t < s.end - TAIL) return s;
    if (s.start > t) break;
  }
  return null;
}

export const sameSegment = (a: SkipSegment | null | undefined, b: SkipSegment | null | undefined): boolean =>
  !!a && !!b ? a.start === b.start && a.end === b.end : !a && !b;
