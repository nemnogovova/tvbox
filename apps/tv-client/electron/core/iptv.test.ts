import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IptvService, buildOpenChannels, countryForLanguage, parseM3u, rankChannels, rewriteHls, type ChannelRec } from './iptv';

describe('IPTV helpers', () => {
  it('parses an M3U playlist with groups, logos and headers', () => {
    const m3u = `#EXTM3U
#EXTINF:-1 tvg-id="perviy" tvg-logo="https://x/1.png" group-title="Эфирные;Новости",Первый канал (1080p)
#EXTVLCOPT:http-user-agent=Mozilla/5.0
https://a.example/1.m3u8
#EXTINF:-1,Без группы
http://b.example/2/index.m3u8

#EXTINF:-1 tvg-logo="javascript:alert(1)",Плохой логотип
https://c.example/3.m3u8
#EXTINF:-1,Не ссылка
rtmp://d.example/live`;
    const list = parseM3u(m3u, 'p1', 'Мой');
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ id: 'own:p1:0', name: 'Первый канал', logo: 'https://x/1.png', categories: ['Эфирные', 'Новости'], playlist: 'Мой' });
    expect(list[0].streams[0]).toEqual({ url: 'https://a.example/1.m3u8', quality: '1080p', userAgent: 'Mozilla/5.0', referrer: undefined });
    expect(list[1]).toMatchObject({ name: 'Без группы', categories: [] });
    expect(list[2].logo).toBeUndefined();
  });

  it('joins the open tables: no adult, closed or stream-less channels', () => {
    const list = buildOpenChannels(
      [
        { id: 'A.ru', name: 'Dom kino', alt_names: ['Дом кино'], country: 'RU', categories: ['news'] },
        { id: 'B.ru', name: 'B', country: 'RU', categories: ['xxx'], is_nsfw: true },
        { id: 'C.ru', name: 'C', country: 'RU', categories: ['movies'], closed: '2020-01-01' },
        { id: 'D.ru', name: 'D', country: 'RU', categories: ['kids'] },
      ],
      [
        { channel: 'A.ru', url: 'https://a/480.m3u8', quality: '480p' },
        { channel: 'A.ru', url: 'https://a/1080.m3u8', quality: '1080p', user_agent: 'UA' },
        { channel: 'B.ru', url: 'https://b.m3u8' },
        { channel: 'C.ru', url: 'https://c.m3u8' },
        { channel: null, url: 'https://orphan.m3u8' },
      ],
      [
        { channel: 'A.ru', url: 'https://logo/small.png', width: 50, feed: null },
        { channel: 'A.ru', url: 'https://logo/big.png', width: 500, feed: null },
      ],
    );
    expect(list.map((c) => c.id)).toEqual(['open:A.ru']);
    expect(list[0].logo).toBe('https://logo/big.png');
    // the Cyrillic name is shown, the Latin one still finds it
    expect(list[0]).toMatchObject({ name: 'Дом кино', alt: ['Dom kino'] });
    expect(rankChannels(list, () => ({ h: 'unknown' }), 'dom kino')).toHaveLength(1);
    // best quality first
    expect(list[0].streams[0]).toMatchObject({ url: 'https://a/1080.m3u8', userAgent: 'UA' });
  });

  it('ranks working, interesting channels first and broken ones last', () => {
    const mk = (id: string, cats: string[], quality = '720p', logo = true): ChannelRec => ({ id, name: id, categories: cats, streams: [{ url: id, quality }], logo: logo ? 'x' : undefined });
    const list = [mk('shop', ['shop']), mk('news', ['news']), mk('broken-movies', ['movies']), mk('movies', ['movies'], '1080p'), mk('religious', ['religious'])];
    const health = (c: ChannelRec) => (c.id === 'broken-movies' ? { h: 'bad' as const } : c.id === 'news' ? { h: 'ok' as const, ms: 300 } : { h: 'unknown' as const });
    expect(rankChannels(list, health).map((c) => c.id)).toEqual(['news', 'movies', 'religious', 'shop', 'broken-movies']);
    // a search puts the name match on top
    expect(rankChannels(list, health, 'shop')[0].id).toBe('shop');
  });

  it('routes everything an HLS playlist points to through the proxy', () => {
    const text = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="key.bin"
#EXT-X-STREAM-INF:BANDWIDTH=1
720/index.m3u8
https://cdn.example/seg1.ts`;
    const out = rewriteHls(text, 'https://host.example/live/master.m3u8', (u) => `P(${u})`);
    expect(out).toContain('URI="P(https://host.example/live/key.bin)"');
    expect(out).toContain('P(https://host.example/live/720/index.m3u8)');
    expect(out).toContain('P(https://cdn.example/seg1.ts)');
    expect(out.split('\n')[0]).toBe('#EXTM3U');
  });

  it('picks the region by the TV language', () => {
    expect(countryForLanguage('ru-RU')).toBe('RU');
    expect(countryForLanguage('sr-RS')).toBe('RS');
    expect(countryForLanguage('en-GB')).toBe('GB');
    expect(countryForLanguage('')).toBe('US');
  });
});

describe('IptvService', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-'));
  const api: Record<string, unknown> = {
    'channels.json': [
      { id: 'One.ru', name: 'Первый', country: 'RU', categories: ['general'] },
      { id: 'Kids.ru', name: 'Детский', country: 'RU', categories: ['kids'] },
      { id: 'Rts.rs', name: 'RTS 1', country: 'RS', categories: ['general'] },
    ],
    'streams.json': [
      { channel: 'One.ru', url: 'https://one/bad.m3u8', quality: '1080p' },
      { channel: 'One.ru', url: 'https://one/good.m3u8', quality: '720p' },
      { channel: 'Kids.ru', url: 'https://kids/dead.m3u8', quality: '720p' },
      { channel: 'Rts.rs', url: 'https://rts/live.m3u8' },
    ],
    'logos.json': [],
  };
  const fakeFetch = async (url: string) => {
    const name = url.split('/').pop()!;
    if (url.startsWith('https://iptv-org')) return new Response(JSON.stringify(api[name]), { status: 200 });
    if (url.includes('good') || url.includes('rts')) return new Response('#EXTM3U\n#EXT-X-VERSION:3', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (url === 'https://pl.example/list.m3u') return new Response('#EXTM3U\n#EXTINF:-1 group-title="Мои",Домашний\nhttps://home/1.m3u8\n', { status: 200 });
    if (url === 'https://pl.example/page.html') return new Response('<html>', { status: 200 });
    return new Response('nope', { status: 404 });
  };

  it('downloads the open list, filters by region, checks streams and reorders', async () => {
    const d = dir();
    const svc = new IptvService(d, fakeFetch as never);
    const first = await svc.browse({}, 'ru-RU');
    expect(first.country).toBe('RU');
    expect(first.channels.map((c) => c.name).sort()).toEqual(['Детский', 'Первый']);
    expect(first.checking).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    const again = await svc.browse({}, 'ru-RU');
    expect(again.channels[0]).toMatchObject({ name: 'Первый', health: 'ok' });
    expect(again.channels[1]).toMatchObject({ name: 'Детский', health: 'bad' });
    // the working stream is tried first
    expect(svc.streamsFor(svc.get('open:One.ru')!)[0].url).toBe('https://one/good.m3u8');
    // Serbian region, all countries, search
    expect((await svc.browse({ country: 'RS' }, 'ru-RU')).channels.map((c) => c.name)).toEqual(['RTS 1']);
    expect((await svc.browse({ country: 'all' }, 'ru-RU')).total).toBe(3);
    expect((await svc.browse({ query: 'детск' }, 'ru-RU')).channels.map((c) => c.name)).toEqual(['Детский']);
    expect((await svc.browse({ category: 'kids' }, 'ru-RU')).channels.map((c) => c.name)).toEqual(['Детский']);
    // cached on disk: a new start has the list at once
    svc.dispose();
    const later = new IptvService(d, (async () => {
      throw new Error('offline');
    }) as never);
    expect((await later.browse({}, 'ru-RU')).total).toBe(2);
  });

  it('remembers the picked country for every phone and after a restart', async () => {
    const d = dir();
    let saved: string | null = null;
    const pref = { get: () => saved, set: (c: string) => (saved = c) };
    const svc = new IptvService(d, fakeFetch as never, undefined, pref);
    expect((await svc.browse({}, 'ru-RU')).country).toBe('RU');
    expect((await svc.browse({ country: 'RS' }, 'ru-RU')).country).toBe('RS');
    expect(saved).toBe('RS');
    // a category / another phone: no country sent, the picked one stays
    expect((await svc.browse({ category: 'general' }, 'ru-RU')).country).toBe('RS');
    svc.dispose();
    const later = new IptvService(d, fakeFetch as never, undefined, pref);
    expect((await later.browse({}, 'ru-RU')).country).toBe('RS');
    // junk is not remembered
    await later.browse({ country: '<script>' }, 'ru-RU');
    expect(saved).toBe('RS');
    later.dispose();
  });

  it('own playlists: added, shown in any region, removed; junk refused', async () => {
    let saved: { id: string; name: string; url: string; channels: number }[] = [];
    const svc = new IptvService(dir(), fakeFetch as never, { get: () => saved, set: (l) => (saved = l) });
    await expect(svc.addPlaylist('ftp://x')).rejects.toThrow('bad_url');
    await expect(svc.addPlaylist('https://pl.example/page.html')).rejects.toThrow('not_a_playlist');
    await expect(svc.addPlaylist('https://pl.example/missing.m3u')).rejects.toThrow('playlist_unreachable');
    const pl = await svc.addPlaylist('https://pl.example/list.m3u', 'Дом');
    expect(pl).toMatchObject({ name: 'Дом', channels: 1 });
    expect(saved).toHaveLength(1);
    const r = await svc.browse({ country: 'RS' }, 'ru-RU');
    expect(r.channels.map((c) => c.name)).toContain('Домашний');
    expect(r.playlists[0]).toMatchObject({ name: 'Дом', channels: 1 });
    expect((await svc.browse({ playlist: pl.id }, 'ru-RU')).channels.map((c) => c.name)).toEqual(['Домашний']);
    svc.removePlaylist(pl.id);
    expect(saved).toEqual([]);
    expect((await svc.browse({ country: 'RS' }, 'ru-RU')).channels.map((c) => c.name)).not.toContain('Домашний');
  });
});

describe('channel up / down', () => {
  it('follows the last list, wraps around and skips dead channels', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-'));
    const ok = async (url: string) => {
      if (url.startsWith('https://iptv-org')) {
        const name = url.split('/').pop();
        const body =
          name === 'channels.json'
            ? ['a', 'b', 'c'].map((x) => ({ id: `${x}.ru`, name: x.toUpperCase(), country: 'RU', categories: ['news'] }))
            : name === 'streams.json'
              ? ['a', 'b', 'c'].map((x) => ({ channel: `${x}.ru`, url: `https://${x}/live.m3u8` }))
              : [];
        return new Response(JSON.stringify(body));
      }
      return url.includes('//b/') ? new Response('', { status: 500 }) : new Response('#EXTM3U');
    };
    const svc = new IptvService(d, ok as never);
    await svc.browse({}, 'ru-RU');
    await new Promise((r) => setTimeout(r, 100));
    const list = (await svc.browse({}, 'ru-RU')).channels.map((c) => c.id);
    expect(list).toEqual(['open:a.ru', 'open:c.ru', 'open:b.ru']);
    expect(svc.neighbor('open:a.ru', 1)?.id).toBe('open:c.ru');
    // B is dead: from C forward wraps to A
    expect(svc.neighbor('open:c.ru', 1)?.id).toBe('open:a.ru');
    expect(svc.neighbor('open:a.ru', -1)?.id).toBe('open:c.ru');
  });
});
