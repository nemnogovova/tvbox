import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IndexerClient } from './indexer';
import { BuiltinTrackers, cp1251, magnetHash, parseJacred, parseKnaben, parseNnm, parseRutor, parseSize, type Raw } from './trackers';

const HASH = 'e0e60e8e5b3fb96e4389f95a56d62d6637a15453';
const RUTOR = `<div id="index"><b>Страницы:  1</b> Результатов поиска 1 (max. 2000)<table width="100%"><tr class="backgr"><td>Добавлен</td></tr><tr class="gai"><td>22&nbsp;Мар&nbsp;11</td><td ><a class="downgif" href="//d.rutor.info/download/102109"><img src="//cdnbunny.org/i/d.gif" alt="D" /></a><a href="magnet:?xt=urn:btih:${HASH}&dn=rutor.info&tr=udp://opentor.net:6969"><img src="//cdnbunny.org/i/m.png" alt="M" /></a>
<a href="/torrent/102109/sintel_sintel-2010-hdrip">Синтел / Sintel (2010) HDRip &amp; &quot;AVC&quot; </a></td> <td align="right">29<img src="//cdnbunny.org/i/com.gif" alt="C" /></td>
<td align="right">229.02&nbsp;MB</td><td align="center"><span class="green"><img src="//cdnbunny.org/t/arrowup.gif" alt="S" />&nbsp;12</span>&nbsp;<img src="//cdnbunny.org/t/arrowdown.gif" alt="L" /><span class="red">&nbsp;2</span></td></tr></table></div>`;
const nnmRow = (forum: string, id: number, dl = true) => `<tr class="prow1">
 <td align="center"><a class="gen" href="tracker.php?f=1339&nm=sintel">${forum}</a></td>
 <td title="" class="genmed"><a class="genmed topictitle" href="viewtopic.php?t=${id}"><b>Синтел / Sintel (2010) BDRip [H.264/720p]</b></a></td>
 <td align="center" nowrap="nowrap">${dl ? `<a href="download.php?id=774498" rel="nofollow" class="genmed">[ <b>DL</b> ]</a>` : ''}</td>
 <td align="center" title="" nowrap="nowrap" class="gensmall"><u>724669694</u> 691 MB</td>
 <td align="center" title="Seeders" class="seedmed"><b>2</b></td>
 <td align="center" title="Leechers" class="leechmed"><b>1</b></td>
 <td align="center" class="gensmall"><u>1433673688</u> 07-06-2015<br>13:41</td></tr>`;

describe('tracker pages', () => {
  it('reads Rutor', () => {
    expect(parseRutor(RUTOR)).toEqual([
      expect.objectContaining({ title: 'Синтел / Sintel (2010) HDRip & "AVC"', seeders: 12, leechers: 2, size: Math.round(229.02 * 1024 ** 2), publishedAt: Date.UTC(2011, 2, 22) }),
    ]);
    expect(parseRutor('<div id="index">Результатов поиска 0</div>')).toEqual([]);
    expect(() => parseRutor('<html>Just a moment</html>')).toThrow('bad_answer');
  });

  it('reads NNM-Club: skips music and closed releases', () => {
    const html = nnmRow('Зарубежные Мультфильмы', 1) + nnmRow('Саундтреки (lossless)', 2) + nnmRow('Зарубежные Мультфильмы', 3, false);
    expect(parseNnm(html, 'https://x', true)).toEqual([
      { title: 'Синтел / Sintel (2010) BDRip [H.264/720p]', size: 724669694, seeders: 2, leechers: 1, tracker: 'NNM-Club', publishedAt: 1433673688000, link: 'https://x/forum/viewtopic.php?t=1' },
    ]);
    expect(parseNnm(html, 'https://x', false)).toHaveLength(2);
  });

  it('reads JacRed and Knaben', () => {
    const j = parseJacred(JSON.stringify({ Results: [{ Title: 'Синтел', Size: 5, Seeders: 2, Peers: 1, Tracker: 'kinozal, rutracker', PublishDate: '2011-04-18T19:55:00Z', MagnetUri: `magnet:?xt=urn:btih:${HASH}` }, { Title: 'no magnet' }] }));
    expect(j).toHaveLength(1);
    expect(j[0]).toMatchObject({ tracker: 'Kinozal, RuTracker', seeders: 2, leechers: 1 });
    expect(parseKnaben(JSON.stringify({ hits: [{ title: 'Sintel', bytes: 7, seeders: 3, peers: 1, tracker: 'YTS', magnetUrl: 'magnet:?xt=urn:btih:AA', hash: 'AA' }] }))[0]).toMatchObject({ tracker: 'YTS', size: 7 });
    expect(() => parseJacred('<html>403</html>')).toThrow();
  });

  it('small helpers', () => {
    expect(cp1251('Ёж 1a')).toBe('%A8%E6%201a');
    expect(parseSize('1,5 GB')).toBe(1.5 * 1024 ** 3);
    expect(magnetHash(`magnet:?xt=urn:btih:${HASH.toUpperCase()}&dn=x`)).toBe(HASH);
    expect(magnetHash('magnet:?xt=urn:btih:4DTA5DS3H64W4Q4J7FNFNVRNMY32CVCT')).toMatch(/^[0-9a-f]{40}$/);
  });
});

const raw = (title: string, tracker: string, x: Partial<Raw> = {}): Raw => ({ title, size: 5e9, seeders: 10, leechers: 0, tracker, magnet: `magnet:?xt=urn:btih:${HASH}`, ...x });
type Src = NonNullable<ConstructorParameters<typeof BuiltinTrackers>[1]>[number];
const src = (id: string, search: Src['search'], x: Partial<Src> = {}): Src => ({ id, name: id, note: '', hosts: ['a'], search, ...x });

describe('BuiltinTrackers', () => {
  it('works with nothing configured and merges the same release from several places', async () => {
    const b = new BuiltinTrackers(() => [], [
      src('one', async () => [raw('Синтел / Sintel (2010) 1080p', 'BitRu, Rutor, MegaPeer, NNM-Club')]),
      src('two', async () => [raw('Синтел (2010) 1080p', 'Rutor', { seeders: 3 })]),
      src('three', async () => [raw('Синтел 2010', 'NNM-Club', { magnet: undefined, link: 'http://x/t=1', size: 5.01e9 })]),
    ]);
    const c = new IndexerClient(() => null, b);
    const r = await c.search({ titles: ['Синтел'], year: 2010 });
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ seeders: 10, tracker: 'BitRu, Rutor, MegaPeer' });
    expect(r.errors).toBeUndefined();
    expect((await c.status()).sources).toHaveLength(3);
  });

  it('tries the mirror, remembers it, and sends no Russian query to a latin-only site', async () => {
    const asked: string[] = [];
    const b = new BuiltinTrackers(() => [], [
      src('m', async (h, q) => {
        asked.push(`${h}:${q}`);
        if (h === 'a') throw new Error('HTTP 502');
        return [raw(q, 'M')];
      }, { hosts: ['a', 'b'], latin: true }),
    ]);
    await b.search(['Синтел', 'Sintel'], true);
    await b.search(['Sintel'], true);
    expect(asked).toEqual(['a:Sintel', 'b:Sintel', 'b:Sintel']);
  });

  it('a dead or slow site neither breaks nor delays the search, and rests afterwards', async () => {
    let dead = 0;
    const b = new BuiltinTrackers(() => [], [
      src('ok', async () => [raw('x', 'ok')]),
      src('dead', async () => { dead++; throw new Error('HTTP 403'); }),
      src('slow', () => new Promise(() => {})),
    ]);
    const r = await b.search(['x'], true, 30);
    expect(r.results).toHaveLength(1);
    expect(r.errors).toEqual(['dead', 'slow']);
    expect((await b.search(['x'], true, 30)).errors).toEqual(['dead', 'slow']);
    expect(dead).toBe(1);
  });

  it('after a full outage asks everybody again', async () => {
    let up = false;
    const b = new BuiltinTrackers(() => [], [src('a', async () => { if (!up) throw new Error('x'); return [raw('Sintel', 'a')]; })]);
    const c = new IndexerClient(() => null, b);
    await expect(c.search({ query: 'Sintel' })).rejects.toThrow(/не ответили/);
    up = true;
    expect((await c.search({ query: 'Sintel' })).results).toHaveLength(1);
  });

  it('respects switched off sources and explains failures in the check', async () => {
    let off = ['b'];
    const b = new BuiltinTrackers(() => off, [src('a', async () => { throw new Error('HTTP 503'); }), src('b', async () => [raw('Sintel', 'b')])]);
    const c = new IndexerClient(() => null, b);
    expect((await c.status(true)).sources).toEqual([
      expect.objectContaining({ id: 'a', ok: false, error: 'сайт ответил ошибкой 503' }),
      expect.objectContaining({ id: 'b', enabled: false }),
    ]);
    off = ['a', 'b'];
    expect((await c.status()).mode === 'none' || (await c.status()).mode === 'auto').toBe(true);
    expect(BuiltinTrackers.known(['rutor', 'zzz', 5])).toEqual(['rutor']);
    expect(BuiltinTrackers.known('x')).toEqual([]);
  });
});

describe('topic page → magnet', () => {
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    server = http.createServer((_q, res) => res.end('<html>' + ' '.repeat(50_000) + `<a href="magnet:?xt=urn:btih:${HASH}">`));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());
  it('finds the magnet far down the page and adds public trackers to it', async () => {
    const r = await new IndexerClient(() => null).resolveLink(base);
    expect(r.magnet).toMatch(new RegExp(`^magnet:\\?xt=urn:btih:${HASH}&tr=udp`));
  });
});
