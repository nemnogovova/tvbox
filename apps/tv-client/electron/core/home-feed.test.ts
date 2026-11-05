import { describe, it, expect } from 'vitest';
import { HomeFeedService, historyCard, twitchCards, youtubeCards } from './home-feed';
import type { PlayTarget } from '../../src/bridge';

const t = (x: Partial<PlayTarget>): PlayTarget => ({ key: Math.random().toString(), kind: 'video', source: 'url', title: 'x', ...x }) as PlayTarget;

describe('home screen feed', () => {
  it('turns what played into cards; the library is shown from the catalog instead', () => {
    expect(historyCard(t({ source: 'youtube', kind: 'youtube', videoId: 'abcdefghijk', title: 'Ролик' }))).toMatchObject({ id: 'youtube:abcdefghijk', image: 'https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg' });
    expect(historyCard(t({ source: 'iptv', channelId: 'Discovery.de', title: 'Discovery', poster: 'logo.png' }))).toMatchObject({ id: 'iptv:Discovery.de', art: 'logo.png' });
    expect(historyCard(t({ source: 'music', kind: 'audio', title: 'Песня · Пикник', artist: 'Пикник', album: 'Иероглиф', poster: 'c.jpg' }))).toMatchObject({ id: 'music:Иероглиф', title: 'Иероглиф', subtitle: 'Пикник', art: 'c.jpg' });
    expect(historyCard(t({ source: 'twitch', kind: 'twitch', twitchChannel: 'shroud', title: 'shroud' }))?.image).toContain('live_user_shroud');
    expect(historyCard(t({ source: 'local', mediaId: 'm1' }))).toBeNull();
    expect(historyCard(t({ source: 'torrent' }))).toBeNull();
  });

  it('server lists become cards: only live Twitch channels, fresh YouTube marked new', () => {
    const fresh = new Date(Date.now() - 3600_000).toISOString();
    const old = new Date(Date.now() - 30 * 86400_000).toISOString();
    const yt = youtubeCards([
      { id: 'a', title: 'A', channel: 'C', channelId: 'c', publishedAt: fresh, thumb: '', duration: 60 },
      { id: 'b', title: 'B', channel: 'C', channelId: 'c', publishedAt: old, thumb: '', duration: 60 },
    ]);
    expect(yt.map((c) => c.note)).toEqual(['Новое', undefined]);
    const tw = twitchCards([
      { login: 'a', name: 'A', live: true, viewers: 24300, game: 'CS2', title: 'ranked' },
      { login: 'b', name: 'B', live: false },
    ]);
    expect(tw).toHaveLength(1);
    expect(tw[0]).toMatchObject({ live: true, note: '24 тыс. зрителей', subtitle: 'CS2 — ranked' });
  });

  it('remembers each new thing once, newest first, and asks the server with the TV token', async () => {
    const db = new Map<string, unknown>();
    const calls: { url: string; auth?: string }[] = [];
    const fetchFn = (async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, auth: init?.headers?.Authorization });
      return new Response(JSON.stringify({ ok: true, data: { youtube: [{ id: 'v1', title: 'V', channel: 'C', channelId: 'c', publishedAt: new Date().toISOString(), thumb: '', duration: 1 }], twitch: [{ login: 'shroud', name: 'shroud', live: true }] } }));
    }) as unknown as typeof fetch;
    const s = new HomeFeedService({
      get: <T,>(k: string) => db.get(k) as T,
      set: (k, v) => db.set(k, v),
      server: () => ({ base: 'https://tv.example', token: 'TVTOKEN' }),
      twitchLogins: () => ['shroud', 'other'],
      fetch: fetchFn,
    });
    const changes: number[] = [];
    s.on('change', () => changes.push(1));
    const a = t({ key: 'k1', source: 'youtube', kind: 'youtube', videoId: 'aaaaaaaaaaa', title: 'A' });
    s.played(a, false); // still loading: nothing yet
    s.played(a, true);
    s.played(a, true); // the same thing keeps playing
    s.played(t({ key: 'k2', source: 'iptv', channelId: 'X', title: 'X' }), true);
    s.played(t({ key: 'k3', source: 'youtube', kind: 'youtube', videoId: 'aaaaaaaaaaa', title: 'A' }), true); // watched again: moves up
    expect(s.value.history.map((c) => c.id)).toEqual(['youtube:aaaaaaaaaaa', 'iptv:X']);
    expect((db.get('home:history') as unknown[]).length).toBe(2);
    await s.refresh(true);
    expect(calls[0]).toEqual({ url: 'https://tv.example/api/tv/home?twitch=shroud%2Cother', auth: 'Bearer TVTOKEN' });
    expect(s.value.youtube[0].id).toBe('youtube:v1');
    expect(s.value.twitch[0].id).toBe('twitch:shroud');
    await s.refresh(); // fresh: not asked again
    expect(calls).toHaveLength(1);
    expect(changes.length).toBe(4);
    // history survives a restart
    const s2 = new HomeFeedService({ get: <T,>(k: string) => db.get(k) as T, set: () => undefined, server: () => null, twitchLogins: () => [] });
    expect(s2.value.history).toHaveLength(2);
    await s2.refresh(true); // not paired: no request, no crash
  });
});
