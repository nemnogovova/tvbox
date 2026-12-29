import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Info, AlertTriangle, XCircle } from 'lucide-react';
import { DEFAULT_IDLE_SETTINGS, type IdleSettings, type MediaItem } from '@tvbox/shared';
import type { PlayTarget, TvStatus, TvUi } from './bridge';
import { Home } from './components/Home';
import { Pairing } from './components/Pairing';
import { Player } from './components/Player';
import { CastView } from './components/CastView';
import { Screensaver, ScreensaverPreload } from './components/Screensaver';
import { useCastReceiver } from './hooks/useCastReceiver';

const INITIAL_STATUS: TvStatus = { conn: 'connecting', serverUrl: '', publicUrl: '', tvName: '', pairing: null, paired: true };

interface Toast {
  id: number;
  message: string;
  kind?: string;
  leaving?: boolean;
}

/** Keeps the last value for a moment after it becomes null, so things can fade out instead of vanishing. */
function useLingering<T>(value: T | null, ms: number): { value: T | null; leaving: boolean } {
  const [kept, setKept] = useState<T | null>(value);
  useEffect(() => {
    if (value) return setKept(value);
    const t = setTimeout(() => setKept(null), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return { value: value ?? kept, leaving: !value && !!kept };
}

export default function App() {
  const [status, setStatus] = useState<TvStatus>(INITIAL_STATUS);
  const [target, setTarget] = useState<PlayTarget | null>(null);
  const [catalog, setCatalog] = useState<MediaItem[]>([]);
  const [idle, setIdle] = useState<IdleSettings>(DEFAULT_IDLE_SETTINGS);
  const [saver, setSaver] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [launching, setLaunching] = useState<{ name: string; icon?: string } | null>(null);
  const [ui, setUi] = useState<TvUi>({ scale: 1, windowed: false, party: null });
  const cast = useCastReceiver();
  const activity = useRef(Date.now());

  const poke = () => {
    activity.current = Date.now();
    setSaver(false);
  };

  useEffect(() => {
    void window.tvbox.getStatus().then(setStatus);
    void window.tvbox.getCatalog().then(setCatalog);
    void window.tvbox.getIdle().then(setIdle);
    // older main process (dev): no interface settings
    void window.tvbox.getUi?.().then(setUi).catch(() => undefined);
    let seq = 1;
    const offs = [
      window.tvbox.onStatus(setStatus),
      window.tvbox.onUi?.((u) => setUi(u)) ?? (() => undefined),
      window.tvbox.onCatalog(setCatalog),
      window.tvbox.onIdle((s) => {
        setIdle(s);
        poke();
      }),
      window.tvbox.onLoad((t) => {
        setTarget(t);
        poke();
      }),
      window.tvbox.onCommand(() => poke()),
      window.tvbox.onActivity(() => poke()),
      window.tvbox.onLaunching((a) => {
        setLaunching(a);
        poke();
      }),
      window.tvbox.onToast((t) => {
        const id = seq++;
        setToasts((x) => [...x.slice(-2), { id, ...t }]);
        setTimeout(() => setToasts((x) => x.map((y) => (y.id === id ? { ...y, leaving: true } : y))), 4600);
        setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 5100);
      }),
    ];
    return () => offs.forEach((o) => o());
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(ui.scale || 1));
  }, [ui.scale]);

  useEffect(() => {
    if (cast.active) poke();
  }, [cast.active, cast.label]);

  // screensaver
  useEffect(() => {
    const t = setInterval(() => {
      if (idle.screensaver === 'off' || target || cast.active) return;
      if (Date.now() - activity.current > idle.screensaverMinutes * 60 * 1000) setSaver(true);
    }, 5000);
    return () => clearInterval(t);
  }, [idle.screensaver, idle.screensaverMinutes, target, cast.active]);

  // the "Starting…" screen disappears by itself if the program never shows up
  useEffect(() => {
    if (!launching) return;
    const t = setTimeout(() => setLaunching(null), 90_000);
    return () => clearTimeout(t);
  }, [launching]);

  // local keyboard / TV remote (HDMI-CEC keys arrive as media keys).
  // The mouse pointer is hidden by the main process (it also covers YouTube on top of this page).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT') return;
      poke();
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === ' ' || k.startsWith('Arrow')) e.preventDefault();
      window.tvbox.localKey(k === 'а' ? 'f' : k === 'ь' ? 'm' : k);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const launch = useLingering(launching, 600);
  let screen;
  if (cast.active) screen = <CastView cast={cast} />;
  else if (target) screen = <Player target={target} />;
  else if (status.moving || status.conn === 'pairing' || (!status.paired && status.conn !== 'online')) screen = <Pairing status={status} />;
  else if (saver && idle.screensaver !== 'off')
    screen = (
      // the screensaver fades in instead of cutting in
      <div className="h-full w-full animate-xfade bg-black">
        <Screensaver idle={idle} catalog={catalog} />
      </div>
    );
  else screen = <Home idle={idle} catalog={catalog} status={status} party={ui.party} />;

  return (
    <div className="relative flex h-full w-full flex-col">
      {ui.windowed && (
        <div className="titlebar flex h-8 shrink-0 items-center gap-2 border-b border-white/5 bg-ink-950 px-3 text-xs font-bold text-fg-dim">
          <span className="h-2 w-2 rounded-[3px] bg-ember" />
          <span className="flex-1 truncate">TVBox · окно на этом экране — подключите телевизор, и TVBox откроется на нём</span>
          {(['minimize', 'maximize', 'close'] as const).map((a) => (
            <button
              key={a}
              aria-label={a === 'minimize' ? 'Свернуть' : a === 'maximize' ? 'Развернуть' : 'Закрыть TVBox'}
              onClick={() => window.tvbox.windowAction?.(a)}
              className="flex h-8 w-10 items-center justify-center text-fg-dim transition hover:bg-white/10 hover:text-fg"
            >
              {a === 'minimize' ? '—' : a === 'maximize' ? '▢' : '✕'}
            </button>
          ))}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {/* each screen comes in softly; a new film / channel inside the player is handled there */}
        <div key={cast.active ? 'cast' : target ? 'player' : screen.type === Pairing ? 'pairing' : saver ? 'saver' : 'home'} className="screen-in absolute inset-0">
          {screen}
        </div>
      </div>
      {!saver && !target && <ScreensaverPreload idle={idle} />}
      {launch.value && <LaunchScreen app={launch.value} leaving={launch.leaving} />}
      {ui.party && !launching && !(screen.type === Home && idle.widgets.some((w) => w.enabled && w.type === 'qr')) && <PartyBadge party={ui.party} />}
      <div className="pointer-events-none absolute right-[2.5vw] top-[3vh] z-50 flex w-[30vw] flex-col gap-3">
        {toasts.map((t) => {
          const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? XCircle : t.kind === 'warning' ? AlertTriangle : Info;
          const color = t.kind === 'success' ? 'text-ok' : t.kind === 'error' ? 'text-bad' : t.kind === 'warning' ? 'text-warn' : 'text-ember';
          return (
            <div
              key={t.id}
              className={`flex items-center gap-4 rounded-3xl border border-white/10 bg-ink-800/90 px-6 py-4 text-[1.3rem] shadow-2xl backdrop-blur-xl transition-all duration-500 ease-out ${t.leaving ? 'translate-x-[2vw] opacity-0' : 'animate-rise'}`}
            >
              <Icon size={28} className={`shrink-0 ${color}`} />
              <span>{t.message}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Guest jukebox: guests scan this and add their songs from their own phones. */
function PartyBadge({ party }: { party: NonNullable<TvUi['party']> }) {
  return (
    <div className="pointer-events-none absolute bottom-[3vh] left-[2vw] z-40 flex animate-rise items-center gap-[1.1rem] rounded-[1.4rem] border border-white/10 bg-ink-900/85 p-[0.8rem] pr-[1.4rem] shadow-2xl backdrop-blur-xl">
      <img src={party.qr} alt="" className="h-[7.5rem] w-[7.5rem] rounded-[0.7rem] bg-white" />
      <div>
        <div className="text-[0.75rem] font-extrabold uppercase tracking-[0.18em] text-ember">Джукбокс</div>
        <div className="mt-[0.3rem] text-[1.05rem] font-semibold leading-snug">
          Наведите камеру —<br />
          добавьте свою песню
        </div>
        <div className="mt-[0.4rem] font-mono text-[0.85rem] tracking-[0.2em] text-fg-dim">{party.code}</div>
      </div>
    </div>
  );
}

/** Full-screen "Starting Jackbox…" while a program launched from the remote opens. */
function LaunchScreen({ app, leaving }: { app: { name: string; icon?: string }; leaving: boolean }) {
  return (
    <div className={`absolute inset-0 z-40 flex flex-col items-center justify-center bg-ink-950/95 backdrop-blur-2xl ${leaving ? 'animate-[fade-out_.6s_ease_forwards]' : 'animate-fade-in'}`}>
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute left-1/2 top-1/2 h-[60vh] w-[60vh] -translate-x-1/2 -translate-y-1/2 animate-pulse-dot rounded-full bg-ember/10 blur-[120px]" />
      </div>
      <div className="relative flex h-[11rem] w-[11rem] items-center justify-center rounded-[2.5rem] border border-white/10 bg-ink-800/80 shadow-2xl">
        {app.icon ? <img src={app.icon} alt="" className="h-[6.5rem] w-[6.5rem] object-contain" /> : <span className="text-[5rem] font-extrabold text-ember">{app.name.charAt(0)}</span>}
        <div className="absolute -inset-[2.7rem] rounded-full border-[0.22rem] border-white/[0.06]" />
        <div className="absolute -inset-[2.7rem] animate-spin rounded-full border-[0.22rem] border-transparent border-t-ember" style={{ animationDuration: '1.1s' }} />
      </div>
      <p className="relative mt-[5.2rem] text-[1.1rem] font-bold uppercase tracking-[0.3em] text-fg-dim">Запускаем</p>
      <h1 className="relative mt-[0.8rem] max-w-[70vw] text-center text-[3.2rem] font-extrabold leading-tight">{app.name}</h1>
      <p className="relative mt-[1.2rem] text-[1.2rem] text-fg-muted">Откроется на весь экран · тачпад и стрелки — на пульте</p>
    </div>
  );
}
