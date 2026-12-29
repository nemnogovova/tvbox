import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { formatDuration, type IdleSettings, type MediaItem, type WidgetConfig } from '@tvbox/shared';
import type { HomeCard, HomeFeed, TvStatus } from '../bridge';
import { mediaSrc } from '../media-src';
import { useWeather, weatherIcon, weatherLabel } from './weather';

/**
 * The home screen. Nothing here is pressed — everything is picked on the phone — so it is a
 * living picture of what this TV is used for: what you were watching, what is new on YouTube,
 * who is live on Twitch, your channels and music, what arrived in the library. One thing at a
 * time fills the screen and slowly gives way to the next; the shelf below shows where we are.
 */

export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

type Shape = 'wide' | 'square' | 'poster' | 'logo';
interface Card extends HomeCard {
  shape: Shape;
  /** the line above the title */
  eyebrow: string;
}
interface Group {
  key: string;
  label: string;
  cards: Card[];
}

const SLIDE_MS = 9000;
const PER_GROUP = 3;
const EMPTY_FEED: HomeFeed = { history: [], youtube: [], twitch: [] };

const inProgress = (m: MediaItem) => !!m.position && !!m.duration && m.position > 30 && m.position < m.duration * 0.92;

function episodeLine(m: MediaItem): string {
  return m.kind === 'episode' ? [`Сезон ${m.season ?? 1}, серия ${m.episode ?? '?'}`, m.episodeTitle].filter(Boolean).join(' — ') : m.year ? String(m.year) : '';
}

/** Newest first, one card per show. */
function recentUnique(catalog: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const m of [...catalog].sort((a, b) => b.addedAt - a.addedAt)) {
    if (m.kind === 'audio') continue;
    const key = m.showKey || m.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

function mediaCard(m: MediaItem, eyebrow: string, withProgress: boolean): Card {
  const left = (m.duration || 0) - (m.position || 0);
  return {
    id: `media:${m.id}`,
    source: withProgress ? 'continue' : 'library',
    title: m.title,
    subtitle: [episodeLine(m), withProgress && left > 0 ? `осталось ${formatDuration(left)}` : ''].filter(Boolean).join(', '),
    image: m.backdrop,
    art: m.backdrop ? undefined : m.poster,
    shape: m.backdrop ? 'wide' : 'poster',
    progress: withProgress && m.duration ? (m.position || 0) / m.duration : undefined,
    eyebrow,
  };
}

const withShape = (c: HomeCard, eyebrow: string): Card => ({
  ...c,
  eyebrow,
  shape: c.image ? 'wide' : c.source === 'iptv' ? 'logo' : 'square',
});

export function buildGroups(catalog: MediaItem[], feed: HomeFeed, show: { continue: boolean; library: boolean }): Group[] {
  const groups: Group[] = [];
  const add = (key: string, label: string, cards: Card[]) => cards.length && groups.push({ key, label, cards: cards.slice(0, 10) });

  if (show.continue)
    add(
      'continue',
      'Продолжить',
      catalog
        .filter(inProgress)
        .sort((a, b) => (b.watchedAt ?? 0) - (a.watchedAt ?? 0))
        .map((m) => mediaCard(m, 'Продолжить просмотр', true)),
    );
  const hist = (s: HomeCard['source']) => feed.history.filter((c) => c.source === s);
  const seenYt = new Set(feed.youtube.map((c) => c.id));
  add('youtube', 'YouTube', [
    ...feed.youtube.map((c) => withShape(c, c.live ? 'В эфире на YouTube' : 'Новое в подписках')),
    ...hist('youtube')
      .filter((c) => !seenYt.has(c.id))
      .map((c) => withShape(c, 'Вы смотрели на YouTube')),
  ]);
  add(
    'twitch',
    'Twitch',
    feed.twitch.map((c) => withShape(c, 'Сейчас в эфире на Twitch')),
  );
  add(
    'iptv',
    'Каналы',
    hist('iptv').map((c) => withShape(c, 'Ваш канал')),
  );
  add(
    'music',
    'Музыка',
    hist('music').map((c) => withShape(c, 'Вы слушали')),
  );
  if (show.library)
    add('library', 'Медиатека', [
      ...recentUnique(catalog).map((m) => mediaCard(m, 'Недавно в медиатеке', false)),
      ...hist('video').map((c) => withShape(c, 'Недавно на телевизоре')),
    ]);
  return groups;
}

/** party: the guest jukebox is on — its QR takes the place of the remote's QR */
export function Home({ idle, catalog, status, party }: { idle: IdleSettings; catalog: MediaItem[]; status: TvStatus; party?: { qr: string; code: string } | null }) {
  const [feed, setFeed] = useState<HomeFeed>(EMPTY_FEED);
  useEffect(() => {
    void window.tvbox.getHome?.().then(setFeed).catch(() => undefined);
    return window.tvbox.onHome?.(setFeed);
  }, []);
  const on = (t: WidgetConfig['type']) => idle.widgets.some((w) => w.enabled && w.type === t);
  const groups = useMemo(() => buildGroups(catalog, feed, { continue: on('continue'), library: on('recent') }), [catalog, feed, idle.widgets]); // eslint-disable-line react-hooks/exhaustive-deps
  const extras = idle.widgets.filter((w) => w.enabled && (w.type === 'api' || w.type === 'custom'));
  const wallpaper = idle.homeBackground === 'image' && idle.wallpaper ? mediaSrc(idle.wallpaper, 'display') : undefined;
  const framed = !!wallpaper || idle.homeBackground === 'plain';

  return (
    <div className="relative h-full w-full overflow-hidden bg-ink-950">
      {groups.length ? (
        <Showcase groups={groups} framed={framed} wallpaper={wallpaper} />
      ) : (
        <Welcome wallpaper={wallpaper} plain={idle.homeBackground === 'plain'} city={on('weather') ? idle.weatherCity : null} />
      )}
      {/* top: the remote on the left, time and weather on the right */}
      <div className="absolute inset-x-[3.4vw] top-[4.6vh] z-20 flex items-start justify-between">
        <div className="flex items-start gap-[1.2vw]">
          {on('qr') && (party ? <JukeboxQr party={party} /> : status.publicUrl ? <RemoteQr code={status.pairing?.code} url={status.pairing?.url || status.publicUrl} big={!groups.length} /> : null)}
          {extras.map((w) => (
            <div key={w.id} className="h-[8.5rem] w-[18rem] overflow-hidden rounded-[1.4rem] bg-white/[0.06] backdrop-blur-xl">
              {w.type === 'api' ? <ApiWidget w={w} /> : <CustomWidget w={w} />}
            </div>
          ))}
        </div>
        {groups.length > 0 && (on('clock') || on('weather')) && <Corner clock={on('clock')} weather={on('weather') ? idle.weatherCity : null} />}
      </div>
      <ConnChip status={status} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The showcase: one big picture at a time, the shelf of its kind below
// ---------------------------------------------------------------------------------------------

interface Slide {
  g: number;
  i: number;
}

function slidesOf(groups: Group[]): Slide[] {
  return groups.flatMap((g, gi) => g.cards.slice(0, PER_GROUP).map((_, i) => ({ g: gi, i })));
}

function Showcase({ groups, framed, wallpaper }: { groups: Group[]; framed: boolean; wallpaper?: string }) {
  const slides = useMemo(() => slidesOf(groups), [groups]);
  const [n, setN] = useState(0);
  const [prev, setPrev] = useState<{ n: number; card: Card } | null>(null);
  const cur = slides[n % slides.length];
  const group = groups[cur.g];
  const card = group.cards[cur.i];

  // the same card stays in front when the lists refresh underneath
  const shown = useRef(card.id);
  useEffect(() => {
    const at = slides.findIndex((s) => groups[s.g].cards[s.i].id === shown.current);
    if (at >= 0 && at !== n % slides.length) setN(at);
  }, [slides]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (slides.length < 2) return;
    const t = setTimeout(() => {
      setPrev({ n, card });
      setN((x) => (x + 1) % slides.length);
    }, SLIDE_MS);
    return () => clearTimeout(t);
  }, [n, slides.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    shown.current = card.id;
    // the next picture is fetched while this one is on screen: no half-loaded image fades in
    const next = slides[(n + 1) % slides.length];
    const c = next && groups[next.g]?.cards[next.i];
    for (const src of [c?.image, c?.art]) if (src) new Image().src = src;
    if (!prev) return;
    const t = setTimeout(() => setPrev(null), 1800);
    return () => clearTimeout(t);
  }, [n]); // eslint-disable-line react-hooks/exhaustive-deps

  const groupStart = slides.findIndex((s) => s.g === cur.g);
  const groupSlides = slides.filter((s) => s.g === cur.g).length;

  return (
    <>
      <div className="absolute inset-0">
        {prev && <Backdrop key={`b${prev.n}`} card={prev.card} framed={framed} wallpaper={wallpaper} leaving />}
        <Backdrop key={`b${n}`} card={card} framed={framed} wallpaper={wallpaper} />
        {/* legibility: dark on the left for the words, at the bottom for the shelf */}
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(5,6,10,.92)_0%,rgba(5,6,10,.7)_32%,rgba(5,6,10,.15)_62%,rgba(5,6,10,0)_80%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(0deg,rgba(5,6,10,1)_0%,rgba(5,6,10,.85)_24%,rgba(5,6,10,0)_52%)]" />
        <div className="absolute inset-x-0 top-0 h-[22vh] bg-[linear-gradient(180deg,rgba(5,6,10,.55),rgba(5,6,10,0))]" />
      </div>

      <div className="absolute bottom-[36vh] left-[3.4vw] z-10 w-[48vw]">
        {prev && <Caption key={`c${prev.n}`} card={prev.card} leaving />}
        <Caption key={`c${n}`} card={card} />
      </div>

      <div className="absolute inset-x-0 bottom-[3.2vh] z-10">
        <div className="mb-[2.2vh] flex items-end gap-[2.4vw] px-[3.4vw]">
          {groups.map((g, gi) => (
            <div key={g.key} className={`relative pb-[0.7rem] text-[1.35rem] font-bold transition-colors duration-700 ${gi === cur.g ? 'text-fg' : 'text-fg-dim/70'}`}>
              {g.label}
              <span className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden rounded-full bg-white/[0.08]" style={{ opacity: gi === cur.g ? 1 : 0, transition: 'opacity .7s' }}>
                {gi === cur.g && slides.length > 1 && (
                  <span
                    key={`${cur.g}-${groupStart}-${n - (n % slides.length)}`}
                    className="block h-full origin-left rounded-full bg-fg"
                    style={{ animation: `grow ${groupSlides * SLIDE_MS}ms linear forwards`, animationDelay: `-${(n % slides.length - groupStart) * SLIDE_MS}ms` }}
                  />
                )}
              </span>
            </div>
          ))}
        </div>
        <Shelf group={group} active={cur.i} />
      </div>
    </>
  );
}

/** The big picture. A wide one fills the screen and drifts; a cover / logo floats on its own colours. */
function Backdrop({ card, framed, wallpaper, leaving }: { card: Card; framed: boolean; wallpaper?: string; leaving?: boolean }) {
  const [src, setSrc] = useState(card.image);
  const fail = () => setSrc(src?.includes('maxresdefault') ? src.replace('maxresdefault', 'hqdefault') : undefined);
  const wide = card.shape === 'wide' && src && !framed;
  return (
    <div className={`absolute inset-0 ${leaving ? 'animate-[fade-out_1.6s_ease_forwards]' : 'animate-[fade-in_1.6s_cubic-bezier(.4,0,.2,1)]'}`}>
      {wide ? (
        <img src={src} onError={fail} alt="" className="absolute inset-0 h-full w-full object-cover will-change-transform" style={{ animation: `kenburns-slow ${SLIDE_MS + 2000}ms linear forwards` }} />
      ) : (
        <>
          {wallpaper ? (
            <img src={wallpaper} alt="" className="absolute inset-0 h-full w-full object-cover opacity-70" />
          ) : card.shape === 'logo' || !(card.art || src) ? (
            // a channel logo is mostly white: its blur would be grey — the house colours instead
            <Ambient />
          ) : (
            <img src={card.art || src} alt="" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-55 blur-[90px] saturate-150" />
          )}
          <div className="absolute right-[9vw] top-[12vh] flex h-[46vh] items-center will-change-transform" style={{ animation: `float-art ${SLIDE_MS + 2000}ms ease-out forwards` }}>
            <Art card={card} src={src} onError={fail} size="hero" />
          </div>
        </>
      )}
    </div>
  );
}

/** imgur answers a deleted picture with its own 161×81 "removed" image instead of an error */
const isPlaceholder = (img: HTMLImageElement) => img.naturalWidth === 161 && img.naturalHeight === 81;

function Art({ card, src, onError, size }: { card: Card; src?: string; onError?: () => void; size: 'hero' | 'tile' }) {
  const hero = size === 'hero';
  const pic = card.shape === 'wide' ? src : card.art || src;
  const [bad, setBad] = useState<string | null>(null);
  const broken = () => {
    setBad(pic || null);
    onError?.();
  };
  const check = (e: React.SyntheticEvent<HTMLImageElement>) => isPlaceholder(e.currentTarget) && broken();
  if (!pic || bad === pic) return <Monogram title={card.title} hero={hero} logo={card.shape === 'logo'} />;
  if (card.shape === 'logo')
    return (
      <div className={`flex items-center justify-center bg-white/[0.94] shadow-[0_40px_120px_-30px_rgba(0,0,0,.9)] ${hero ? 'h-[34vh] w-[34vh] rounded-[3rem] p-[5vh]' : 'h-full w-full rounded-[1rem] p-[18%]'}`}>
        <img src={pic} onError={broken} onLoad={check} alt="" className="max-h-full max-w-full object-contain" />
      </div>
    );
  const dims =
    card.shape === 'poster' ? (hero ? 'h-[50vh] aspect-[2/3]' : 'h-full aspect-[2/3]') : card.shape === 'square' ? (hero ? 'h-[40vh] aspect-square' : 'h-full aspect-square') : hero ? 'h-[40vh] aspect-video' : 'h-full w-full';
  return <img src={pic} onError={broken} onLoad={check} alt="" className={`${dims} object-cover ${hero ? 'rounded-[2rem] shadow-[0_40px_120px_-30px_rgba(0,0,0,.9)]' : ''}`} />;
}

/** No picture (or a dead logo link): the name itself, set large */
function Monogram({ title, hero, logo }: { title: string; hero: boolean; logo?: boolean }) {
  return (
    <div
      className={`flex items-center justify-center overflow-hidden bg-gradient-to-br from-ink-700 to-ink-850 px-[8%] text-center font-extrabold leading-tight text-fg ${hero ? 'h-[34vh] w-[34vh] rounded-[3rem] text-[2.6rem] shadow-[0_40px_120px_-30px_rgba(0,0,0,.9)]' : `h-full ${logo ? 'w-full rounded-[1rem]' : 'aspect-square'} text-[1rem]`}`}
    >
      <span className="line-clamp-3">{title}</span>
    </div>
  );
}

function Caption({ card, leaving }: { card: Card; leaving?: boolean }) {
  return (
    <div className={`absolute bottom-0 left-0 w-full ${leaving ? 'animate-[fade-out_.6s_ease_forwards]' : ''}`}>
      <div className="flex items-center gap-[0.7rem] text-[1.3rem] font-semibold text-fg-muted" style={leaving ? undefined : { animation: 'caption-in 1s cubic-bezier(.2,.8,.2,1) .25s both' }}>
        {card.live && <span className="h-[0.7rem] w-[0.7rem] animate-pulse-dot rounded-full bg-[#ff3b3b]" />}
        <span>{card.eyebrow}</span>
        {card.note && !card.live && <span className="rounded-full bg-white/[0.12] px-[0.7rem] py-[0.1rem] text-[1rem] text-fg">{card.note}</span>}
        {card.live && card.note && <span className="text-fg-dim">{card.note}</span>}
      </div>
      <h1
        className="mt-[1.2vh] line-clamp-2 text-[clamp(2.6rem,3.7vw,6.5rem)] font-extrabold leading-[1.04] tracking-[-0.02em] text-fg [text-wrap:balance]"
        style={leaving ? undefined : { animation: 'caption-in 1.1s cubic-bezier(.2,.8,.2,1) .35s both' }}
      >
        {card.title}
      </h1>
      {card.subtitle && (
        <p className="mt-[1.4vh] line-clamp-1 text-[1.45rem] text-fg-muted" style={leaving ? undefined : { animation: 'caption-in 1.1s cubic-bezier(.2,.8,.2,1) .48s both' }}>
          {card.subtitle}
        </p>
      )}
      {card.progress !== undefined && (
        <div className="mt-[2.2vh] h-[5px] w-[22vw] overflow-hidden rounded-full bg-white/15" style={leaving ? undefined : { animation: 'caption-in 1.1s cubic-bezier(.2,.8,.2,1) .55s both' }}>
          <div className="h-full rounded-full bg-fg" style={{ width: `${Math.max(3, card.progress * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

/** The shelf: the cards of the current kind; the one on the big picture is lifted. */
function Shelf({ group, active }: { group: Group; active: number }) {
  const cards = group.cards.slice(0, 8);
  // tiles are 16:9 at 15vh high + gap: the row moves when the lifted card would leave the screen
  const tile = 15 * (16 / 9) * (window.innerHeight / window.innerWidth) + 1.1; // in vw
  const visible = Math.floor(93 / tile);
  const shift = Math.max(0, active - visible + 2) * tile;
  return (
    <div key={group.key} className="overflow-hidden px-[3.4vw] pb-[2vh] pt-[1.6vh]" style={{ animation: 'shelf-in .9s cubic-bezier(.2,.8,.2,1) both' }}>
      <div className="flex gap-[1.1vw] transition-transform duration-[900ms] ease-[cubic-bezier(.2,.8,.2,1)]" style={{ transform: `translateX(-${shift}vw)` }}>
        {cards.map((c, i) => (
          <Tile key={c.id} card={c} active={i === active} />
        ))}
      </div>
    </div>
  );
}

function Tile({ card, active }: { card: Card; active: boolean }) {
  const [src, setSrc] = useState(card.source === 'youtube' ? card.image?.replace('maxresdefault', 'mqdefault') : card.image);
  return (
    <div className={`w-[calc(15vh*16/9)] shrink-0 transition-all duration-700 ease-[cubic-bezier(.2,.8,.2,1)] ${active ? 'opacity-100' : 'opacity-55'}`} style={{ transform: active ? 'translateY(-0.9vh) scale(1.04)' : 'none' }}>
      <div className={`relative aspect-video overflow-hidden rounded-[1.1rem] bg-ink-800 transition-shadow duration-700 ${active ? 'shadow-[0_0_0_3px_rgba(255,255,255,.92),0_24px_60px_-18px_rgba(0,0,0,.9)]' : ''}`}>
        {card.shape === 'wide' && src ? (
          <img src={src} onError={() => setSrc(undefined)} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <>
            {(card.art || card.image) && <img src={card.art || card.image} alt="" className="absolute inset-0 h-full w-full scale-150 object-cover opacity-60 blur-2xl" />}
            <div className="absolute inset-[12%] flex items-center justify-center">
              <Art card={card} src={card.image} size="tile" />
            </div>
          </>
        )}
        {card.progress !== undefined && (
          <div className="absolute inset-x-[0.7rem] bottom-[0.6rem] h-[4px] overflow-hidden rounded-full bg-white/25">
            <div className="h-full bg-fg" style={{ width: `${Math.max(4, card.progress * 100)}%` }} />
          </div>
        )}
        {card.live && <span className="absolute left-[0.6rem] top-[0.6rem] rounded-[0.4rem] bg-[#eb0400] px-[0.45rem] py-[0.1rem] text-[0.8rem] font-extrabold text-white">LIVE</span>}
      </div>
      <div className={`mt-[0.8vh] truncate text-[1.05rem] font-semibold transition-colors duration-700 ${active ? 'text-fg' : 'text-fg-muted'}`}>{card.title}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Nothing to show yet (a fresh TV): the time, the weather and how to start
// ---------------------------------------------------------------------------------------------

function Welcome({ wallpaper, plain, city }: { wallpaper?: string; plain: boolean; city: string | null }) {
  const now = useNow();
  const w = useWeather(city || '');
  const Icon = w ? weatherIcon(w) : null;
  return (
    <>
      <Ambient image={wallpaper} custom={!!wallpaper} plain={plain} />
      {!wallpaper && (
        // the TVBox cube, softly lit: the box is here and ready
        <div className="pointer-events-none absolute right-[12vw] top-1/2 -translate-y-1/2" style={{ animation: 'fade-in 2s ease both' }}>
          <div className="absolute inset-[-30%] rounded-full bg-ember/[0.10] blur-[90px]" style={{ animation: 'breathe 7s ease-in-out infinite' }} />
          <img src="icon.svg" alt="" className="relative h-[42vh] w-[42vh] opacity-90" style={{ animation: 'bob 9s ease-in-out infinite' }} />
        </div>
      )}
      <div className="absolute bottom-[12vh] left-[3.4vw] z-10" style={{ animation: 'caption-in 1.2s cubic-bezier(.2,.8,.2,1) both' }}>
        <div className="text-[1.6rem] font-semibold text-fg-muted">{greeting(now)}</div>
        <div className="tabular text-[clamp(6rem,13vw,20rem)] font-extralight leading-[0.9] tracking-[-0.04em]">{now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>
        <div className="mt-[1.4vh] flex items-center gap-[1.2rem] text-[1.9rem] font-medium text-fg-muted">
          {dateLine(now)}
          {city && w && Icon && (
            <span className="flex items-center gap-[0.6rem] text-fg-dim" style={{ animation: 'fade-in 1.2s ease both' }}>
              <Icon size={30} strokeWidth={1.5} />
              <span className="tabular text-fg-muted">{Math.round(w.temp)}°</span>
              {weatherLabel(w.code).toLowerCase()}
            </span>
          )}
        </div>
        <p className="mt-[5vh] max-w-[40vw] text-[1.35rem] leading-relaxed text-fg-dim">
          Здесь будет то, что вы смотрите и слушаете: продолжение фильмов, новое на YouTube, кто в эфире на Twitch, ваши каналы и музыка. Выбирайте с телефона.
        </p>
      </div>
    </>
  );
}

const greeting = (d: Date) => {
  const h = d.getHours();
  return h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
};
const dateLine = (d: Date) => {
  const s = d.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Time and weather, small, in the corner — the pictures are the point. */
function Corner({ clock, weather }: { clock: boolean; weather: string | null }) {
  const now = useNow();
  const w = useWeather(weather || '');
  const Icon = w ? weatherIcon(w) : null;
  return (
    <div className="flex items-center gap-[1.6vw] text-right" style={{ animation: 'fade-in 1.2s ease both' }}>
      {weather && w && Icon && (
        <div className="flex items-center gap-[0.9rem]">
          <Icon size={38} strokeWidth={1.5} className="text-fg-muted" />
          <div>
            <div className="tabular text-[2.1rem] font-light leading-none">{Math.round(w.temp)}°</div>
            <div className="mt-[0.35rem] text-[0.95rem] text-fg-dim">{weatherLabel(w.code)}</div>
          </div>
        </div>
      )}
      {clock && weather && w && <span className="h-[3.4rem] w-px bg-white/15" />}
      {clock && (
        <div>
          <div className="tabular text-[2.9rem] font-light leading-none tracking-[-0.02em]">{now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>
          <div className="mt-[0.35rem] text-[0.95rem] text-fg-dim">{dateLine(now)}</div>
        </div>
      )}
    </div>
  );
}

/** Background of the empty home screen (and of pairing). A picture chosen by the user is shown brighter. */
export function Ambient({ image, custom, plain }: { image?: string; custom?: boolean; plain?: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {image ? (
        <img key={image} src={image} alt="" className={`absolute inset-0 h-full w-full animate-drift object-cover ${custom ? 'opacity-80' : 'opacity-40'}`} />
      ) : (
        !plain && (
          <>
            <div className="absolute -left-[12vw] -top-[25vh] h-[80vh] w-[65vw] rounded-full bg-ember/[0.16] blur-[140px]" style={{ animation: 'aurora-a 38s ease-in-out infinite alternate' }} />
            <div className="absolute -bottom-[30vh] right-[-12vw] h-[80vh] w-[65vw] rounded-full bg-indigo-500/[0.13] blur-[160px]" style={{ animation: 'aurora-b 46s ease-in-out infinite alternate' }} />
          </>
        )
      )}
      <div className={`absolute inset-0 bg-gradient-to-br ${custom ? 'from-ink-950/60 via-ink-950/25 to-ink-950/70' : 'from-ink-950/75 via-ink-950/40 to-ink-950/90'}`} />
    </div>
  );
}

function ConnChip({ status }: { status: TvStatus }) {
  if (status.conn === 'online') return null;
  const text = status.conn === 'replaced' ? 'Подключён другой телевизор' : status.conn === 'connecting' ? 'Подключаемся к серверу' : 'Нет связи с сервером';
  // the internet server is gone: the TV can serve the remote itself to the home network
  const offerLocal = status.conn === 'offline' && !status.local;
  return (
    <div className="absolute bottom-[1.6vh] left-1/2 z-30 flex -translate-x-1/2 animate-fade-in items-center gap-3 rounded-full bg-black/60 px-6 py-3 text-[1.1rem] text-fg-muted backdrop-blur">
      <span className="h-3 w-3 animate-pulse-dot rounded-full bg-warn" /> {text}
      {offerLocal && (
        <button className="ml-2 rounded-full bg-white/10 px-4 py-1 text-fg hover:bg-white/20" onClick={() => void window.tvbox.setServerUrl('local')}>
          Работать без интернета
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// QR codes: how to start using the TV from a phone
// ---------------------------------------------------------------------------------------------

function useQr(url: string): string {
  const [img, setImg] = useState('');
  useEffect(() => {
    if (!url) return setImg('');
    void QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: '#0b0c10', light: '#ffffff' } })
      .then(setImg)
      .catch(() => setImg(''));
  }, [url]);
  return img;
}

function RemoteQr({ url, big, code }: { url: string; big: boolean; code?: string }) {
  const img = useQr(url);
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // keep
  }
  if (!img) return null;
  return (
    <div className="flex items-center gap-[1rem] rounded-[1.4rem] bg-ink-950/45 p-[0.7rem] pr-[1.3rem] backdrop-blur-xl" style={{ animation: 'fade-in 1.2s ease both' }}>
      <img src={img} alt="" className={`${big ? 'h-[9rem] w-[9rem]' : 'h-[5.6rem] w-[5.6rem]'} rounded-[0.8rem]`} />
      <div className="text-[1rem] leading-snug">
        <div className="font-semibold">{code ? 'Выбрать этот ТВ' : 'Открыть веб-пульт'}</div>
        {code ? <>
          <div className="my-1 font-mono text-[1.6rem] font-bold tracking-[0.16em]">{code}</div>
          <div className="text-[0.9rem] text-fg-muted">Пульт → «Добавить телевизор»</div>
          <button onClick={() => void window.tvbox.moveScreen(true)} className="mt-2 rounded-full bg-white/10 px-3 py-1.5 text-[0.9rem] hover:bg-white/20">Перенести в другой дом</button>
        </> : <div className="text-fg-dim">{host}</div>}
      </div>
    </div>
  );
}

function JukeboxQr({ party }: { party: { qr: string; code: string } }) {
  return (
    <div className="flex items-center gap-[1rem] rounded-[1.4rem] bg-ink-950/55 p-[0.7rem] pr-[1.3rem] backdrop-blur-xl" style={{ animation: 'fade-in 1.2s ease both' }}>
      <img src={party.qr} alt="" className="h-[7.5rem] w-[7.5rem] rounded-[0.8rem] bg-white" />
      <div className="text-[1.05rem] leading-snug">
        <div className="font-bold text-ember">Джукбокс</div>
        <div className="font-semibold">Наведите камеру и добавьте свою песню</div>
        <div className="mt-[0.2rem] tracking-[0.2em] text-fg-dim">{party.code}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The user's own widgets (a number from an API, or their own HTML)
// ---------------------------------------------------------------------------------------------

function getPath(obj: unknown, p: string): unknown {
  if (!p) return obj;
  return p.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function ApiWidget({ w }: { w: WidgetConfig }) {
  const [value, setValue] = useState<string>('…');
  useEffect(() => {
    if (!w.apiUrl) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(w.apiUrl!);
        const text = await res.text();
        let v: unknown = text;
        try {
          v = getPath(JSON.parse(text), w.apiPath || '');
        } catch {
          // plain text
        }
        if (!cancelled) setValue(typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v));
      } catch {
        if (!cancelled) setValue('нет данных');
      }
    };
    void load();
    const t = setInterval(load, Math.max(15, w.apiRefreshSec || 300) * 1000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [w.apiUrl, w.apiPath, w.apiRefreshSec]);
  const long = value.length > 24;
  return (
    <div className="flex h-full flex-col justify-center px-[1.3rem]">
      <div className="text-[0.95rem] font-semibold text-fg-dim">{w.title}</div>
      <div className={`mt-1 overflow-hidden font-light ${long ? 'line-clamp-3 whitespace-pre-wrap text-[1.1rem]' : 'tabular text-[2.4rem] leading-none'}`}>{value}</div>
    </div>
  );
}

function CustomWidget({ w }: { w: WidgetConfig }) {
  const doc = useMemo(
    () =>
      `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:transparent;color:#eceef3;font-family:'Segoe UI',system-ui,sans-serif;overflow:hidden}${w.css || ''}</style></head><body>${w.html || ''}<script>${(w.js || '').replace(/<\/script/gi, '<\\/script')}<\/script></body></html>`,
    [w.html, w.css, w.js],
  );
  return <iframe title={w.title || 'widget'} sandbox="allow-scripts" srcDoc={doc} className="h-full w-full border-0 bg-transparent" />;
}
