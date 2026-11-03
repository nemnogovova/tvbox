import { describe, it, expect } from 'vitest';
import { activeSegment, normalizeSegments, sameSegment } from './sponsor';

describe('SponsorBlock segments', () => {
  const raw = [
    { segment: [120, 180], category: 'sponsor', actionType: 'skip' },
    { segment: [10, 10.5], category: 'sponsor', actionType: 'skip' }, // too short
    { segment: [179.5, 190], category: 'interaction', actionType: 'skip' }, // joins the sponsor read
    { segment: [300, 330], category: 'selfpromo' },
    { segment: [400, 420], category: 'sponsor', actionType: 'mute' }, // not a skip
    { segment: [500, 520], category: 'unknown_cat', actionType: 'skip' },
    { segment: ['x', 20], category: 'sponsor' },
    null,
    'junk',
  ];

  it('keeps valid skip segments, sorted and merged', () => {
    expect(normalizeSegments(raw)).toEqual([
      { start: 120, end: 190, category: 'sponsor' },
      { start: 300, end: 330, category: 'selfpromo' },
    ]);
  });

  it('survives garbage', () => {
    expect(normalizeSegments(null)).toEqual([]);
    expect(normalizeSegments({})).toEqual([]);
    expect(normalizeSegments([{ segment: [5] }])).toEqual([]);
  });

  it('clips to the video length', () => {
    expect(normalizeSegments([{ segment: [590, 900], category: 'outro' }], 600)).toEqual([{ start: 590, end: 600, category: 'outro' }]);
    // nothing left after clipping
    expect(normalizeSegments([{ segment: [599.5, 900], category: 'outro' }], 600)).toEqual([]);
  });

  it('finds the segment playing now', () => {
    const segs = normalizeSegments(raw);
    expect(activeSegment(segs, 100)).toBeNull();
    expect(activeSegment(segs, 119.9)).toMatchObject({ start: 120 }); // a hair early: still offered
    expect(activeSegment(segs, 150)).toMatchObject({ start: 120, end: 190 });
    expect(activeSegment(segs, 189.5)).toBeNull(); // practically over
    expect(activeSegment(segs, 310)).toMatchObject({ category: 'selfpromo' });
    expect(activeSegment(segs, 1000)).toBeNull();
    expect(activeSegment([], 10)).toBeNull();
  });

  it('compares segments', () => {
    const a = { start: 1, end: 5, category: 'sponsor' as const };
    expect(sameSegment(a, { ...a })).toBe(true);
    expect(sameSegment(a, { ...a, end: 6 })).toBe(false);
    expect(sameSegment(a, null)).toBe(false);
    expect(sameSegment(undefined, null)).toBe(true);
  });
});
