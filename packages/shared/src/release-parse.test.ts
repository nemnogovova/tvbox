import { describe, expect, it } from 'vitest';
import { parseRelease, rankRelease, titleMatches } from './release-parse';

describe('parseRelease', () => {
  it('reads a typical rutracker movie release', () => {
    const r = parseRelease('Дюна: Часть вторая / Dune: Part Two (Дени Вильнёв) [2024, США, фантастика, WEB-DL 1080p] Dub + Original + Sub');
    expect(r.quality).toBe('1080p');
    expect(r.tags).toContain('WEB-DL');
    expect(r.tags).toContain('Дубляж');
    expect(r.russianAudio).toBe(true);
    expect(r.years).toContain(2024);
    expect(r.cam).toBe(false);
  });

  it('reads the "| D |" marker and 4K HDR', () => {
    const r = parseRelease('Оппенгеймер / Oppenheimer (2023) UHD WEB-DL 2160p | HDR | D | Лицензия');
    expect(r.quality).toBe('2160p');
    expect(r.tags).toEqual(expect.arrayContaining(['HDR', 'Дубляж']));
  });

  it('reads season packs', () => {
    const a = parseRelease('Извне / From / Сезон: 2 / Серии: 1-10 из 10 [2023, США, ужасы, WEB-DL 1080p] MVO (LostFilm)');
    expect(a.season).toBe(2);
    expect(a.pack).toBe(true);
    expect(a.tags).toContain('Многоголосый');
    const b = parseRelease('The.Bear.S03.1080p.WEB-DL.H.265-NTb');
    expect(b.season).toBe(3);
    expect(b.pack).toBe(true);
    expect(b.tags).toContain('HEVC');
    const c = parseRelease('Severance.S02E05.1080p.WEB.h264');
    expect(c).toMatchObject({ season: 2, episode: 5, pack: false });
    const d = parseRelease('Друзья / Friends / Сезон: 1-10 [1994-2004, BDRip 720p]');
    expect(d).toMatchObject({ season: 1, seasonTo: 10, pack: true, quality: '720p' });
  });

  it('reads the audio marks of Kinozal and Rutor', () => {
    const tag = (t: string) => parseRelease(t).tags.filter((x) => /Дубл|голос|Автор|Субт/.test(x)).join();
    expect(tag('Синтел / Sintel / 2010 / ДБ, СТ / BDRip (1080p)')).toBe('Дубляж');
    expect(tag('Синтел / Sintel / 2010 / ПМ, АП (Гаврилов) / BDRip')).toBe('Многоголосый');
    expect(tag('Синтел / Sintel / 2010 / АП (Дольский), СТ / BDRip')).toBe('Авторский');
    expect(tag('Синтел / Sintel / 2010 / СТ / BDRip')).toBe('Субтитры');
    expect(tag('Синтел / Sintel (2010) BDRip | P2')).toBe('Многоголосый');
    expect(parseRelease('Синтел / 2010 / РУ / WEB-DL (720p)').russianAudio).toBe(true);
    expect(parseRelease('Sintel 2010 BDRip Original + Rus Sub').russianAudio).toBe(false);
    expect(parseRelease('Синтел (2010) BDRemux | 4К | SDR').quality).toBe('2160p');
  });

  it('tells the season from the episode numbers next to it', () => {
    const s = (t: string) => {
      const r = parseRelease(t);
      return [r.season, r.seasonTo ?? null, r.pack];
    };
    expect(s('Извне (3 сезон: 1-10 серии из 10) / From / 2024 / ПМ (LostFilm) / WEB-DL (1080p)')).toEqual([3, null, true]);
    expect(s('Извне (1-4 сезоны: 1-40 серии из 40) / From / 2022-2026 / ПМ')).toEqual([1, 4, true]);
    expect(s('Шерлок (2 сезон: 3 серия из 3) / Sherlock')).toEqual([2, null, true]);
    expect(s('Друзья 5 сезон (1-24 из 24) / Friends')).toEqual([5, null, true]);
    expect(s('Пацаны / The Boys (2019) WEB-DLRip (сезон 4, серии 1-8 из 8) LostFilm')).toEqual([4, null, true]);
    expect(s('Пацаны / The Boys / Сезон: 1-3 из 5 / Серии: 1-24 из 24 [2019]')).toEqual([1, 3, true]);
    expect(s('Пацаны / The Boys / Сезон 2 / Серии 1-8 из 8')).toEqual([2, null, true]);
    expect(s('Извне / From [2 сезон] (2023) WEB-DL')).toEqual([2, null, true]);
    expect(s('Извне / 2 сезон 5 серия [2023, 1080p]')).toEqual([2, null, true]);
    expect(s('Извне / From [S02-03] (2023-2024) WEB-DL')).toEqual([2, 3, true]);
    expect(s('24 часа / 24 / Сезон: 7 / Серии: 1-24 из 24')).toEqual([7, null, true]);
  });

  it('flags camrips', () => {
    expect(parseRelease('Movie 2026 CAMRip').cam).toBe(true);
    expect(parseRelease('Movie 2026 HDTS 1080p').cam).toBe(true);
    expect(parseRelease('Movie 2026 WEB-DL 1080p DTS').cam).toBe(false);
  });
});

describe('titleMatches', () => {
  it('matches Russian or original titles, ignoring punctuation and ё', () => {
    expect(titleMatches('Ёлки 5 (2016) WEB-DL', ['Елки 5'])).toBe(true);
    expect(titleMatches('Dune: Part Two 2024', ['Дюна: Часть вторая', 'Dune: Part Two'])).toBe(true);
    expect(titleMatches('Dune 1984', ['Dune: Part Two'])).toBe(false);
  });
});

describe('rankRelease', () => {
  const wanted = { titles: ['Дюна: Часть вторая', 'Dune: Part Two'], year: 2024, type: 'movie' as const };
  it('prefers matched, dubbed 1080p with seeds over a camrip and a wrong title', () => {
    const good = rankRelease({ title: 'Дюна: Часть вторая / Dune: Part Two [2024, WEB-DL 1080p] Dub', size: 12e9, seeders: 300, wanted });
    const cam = rankRelease({ title: 'Дюна: Часть вторая [2024, CAMRip] ', size: 1.4e9, seeders: 900, wanted });
    const wrong = rankRelease({ title: 'Dune (1984) BDRip 1080p Dub', size: 10e9, seeders: 500, wanted });
    expect(good.matched).toBe(true);
    expect(wrong.matched).toBe(false);
    expect(good.score).toBeGreaterThan(cam.score);
    expect(good.score).toBeGreaterThan(wrong.score);
  });
  it('puts a Russian release above a foreign one with more seeds, but not a dead one', () => {
    const w = { titles: ['Синтел', 'Sintel'], year: 2010, type: 'movie' as const };
    const s = (title: string, seeders: number) => rankRelease({ title, size: 5e9, seeders, wanted: w }).score;
    const foreign = s('Sintel.2010.1080p.BluRay.x264', 100);
    expect(s('Синтел / Sintel / 2010 / ДБ / BDRip (1080p)', 5)).toBeGreaterThan(foreign);
    expect(s('Синтел / Sintel / 2010 / ДБ / BDRip (1080p)', 0)).toBeLessThan(foreign);
    // no Russian title in the request: nothing to prefer
    expect(rankRelease({ title: 'Sintel 2010 1080p', size: 5e9, seeders: 9, wanted: { ...w, titles: ['Sintel'] } }).score).toBe(
      rankRelease({ title: 'Sintel 2010 1080p', size: 5e9, seeders: 9, wanted: w }).score + 200,
    );
  });
  it('checks the season of series', () => {
    const w = { titles: ['Извне', 'From'], type: 'tv' as const, season: 2 };
    expect(rankRelease({ title: 'Извне / From / Сезон: 2 [2023, WEB-DL 1080p]', size: 20e9, seeders: 50, wanted: w }).matched).toBe(true);
    expect(rankRelease({ title: 'Извне / From / Сезон: 1 [2022, WEB-DL 1080p]', size: 20e9, seeders: 50, wanted: w }).matched).toBe(false);
    expect(rankRelease({ title: 'Извне / From / Сезоны: 1-3 [2022-2024]', size: 60e9, seeders: 50, wanted: w }).matched).toBe(true);
    // Kinozal: the episode range is not a season range
    expect(rankRelease({ title: 'Извне (1 сезон: 1-10 серии из 10) / From / 2022 / ПМ / WEB-DL (1080p)', size: 27e9, seeders: 141, wanted: w }).matched).toBe(false);
    const one = rankRelease({ title: 'Извне (2 сезон: 1-10 серии из 10) / From / 2023 / ПМ / WEB-DL (1080p)', size: 30e9, seeders: 40, wanted: w });
    expect(one.matched).toBe(true);
    expect(one.score).toBeGreaterThan(rankRelease({ title: 'Извне (1-3 сезоны: 1-30 серии из 30) / From / 2022-2024 / ПМ / WEB-DL (1080p)', size: 90e9, seeders: 100, wanted: w }).score);
  });
});
