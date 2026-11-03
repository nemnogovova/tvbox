import { describe, it, expect } from 'vitest';
import { SponsorBlock } from './sponsorblock';

const reply = (status: number, body: unknown) => async () => ({ ok: status < 300, status, json: async () => body });

describe('SponsorBlock client', () => {
  it('sends only a hash prefix and picks its own video', async () => {
    const urls: string[] = [];
    const sb = new SponsorBlock(async (url) => {
      urls.push(url);
      return reply(200, [
        { videoID: 'otherVideo1', segments: [{ segment: [0, 30], category: 'sponsor', actionType: 'skip' }] },
        { videoID: 'UTBUlk-2Qrs', segments: [{ segment: [0, 52.3], category: 'sponsor', actionType: 'skip', videoDuration: 1089 }] },
      ])();
    });
    expect(await sb.segments('UTBUlk-2Qrs')).toEqual([{ start: 0, end: 52.3, category: 'sponsor' }]);
    expect(urls[0]).toContain('/skipSegments/a2b3?');
    expect(urls[0]).not.toContain('UTBUlk-2Qrs');
    // cached: no second request
    await sb.segments('UTBUlk-2Qrs');
    expect(urls.length).toBe(1);
  });

  it('404 means "no segments" and is remembered; outages are retried', async () => {
    let calls = 0;
    const none = new SponsorBlock(async () => (calls++, reply(404, null)()));
    expect(await none.segments('dQw4w9WgXcQ')).toEqual([]);
    expect(await none.segments('dQw4w9WgXcQ')).toEqual([]);
    expect(calls).toBe(1);

    let n = 0;
    const flaky = new SponsorBlock(async () => {
      n++;
      if (n === 1) throw new Error('offline');
      return reply(500, null)();
    });
    expect(await flaky.segments('dQw4w9WgXcQ')).toEqual([]);
    expect(await flaky.segments('dQw4w9WgXcQ')).toEqual([]);
    expect(n).toBe(2);
    expect(flaky.peek('dQw4w9WgXcQ')).toBeUndefined();
  });

  it('one request for parallel asks, nothing for bad ids', async () => {
    let calls = 0;
    const sb = new SponsorBlock(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return reply(404, null)();
    });
    await Promise.all([sb.segments('abcdefghijk'), sb.segments('abcdefghijk'), sb.segments('abcdefghijk')]);
    expect(calls).toBe(1);
    expect(await sb.segments('<script>')).toEqual([]);
    expect(calls).toBe(1);
  });
});
