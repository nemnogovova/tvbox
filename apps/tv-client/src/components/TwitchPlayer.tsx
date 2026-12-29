import { useEffect, useRef, useState } from 'react';
import { soundAccess, type PlayerCommand, type PlayTarget, type RendererStatus } from '../bridge';

/**
 * Twitch through its official embedded player (player.twitch.tv): live channels and past
 * broadcasts. TVBox drives it through the embed's JS API — play / pause / seek from the remote,
 * the TV audio router applies the selected output to the embedded player's media.
 */
interface TwitchEmbed {
  play(): void;
  pause(): void;
  seek(t: number): void;
  isPaused(): boolean;
  getCurrentTime(): number;
  getDuration(): number;
  getEnded(): boolean;
  setVolume(v: number): void;
  setMuted(m: boolean): void;
  addEventListener(e: string, cb: () => void): void;
}
interface TwitchGlobal {
  Player: { new (el: string | HTMLElement, opts: Record<string, unknown>): TwitchEmbed } & Record<string, string>;
}
declare global {
  interface Window {
    Twitch?: TwitchGlobal;
  }
}

const SCRIPT = 'https://player.twitch.tv/js/embed/v1.js';
let loading: Promise<TwitchGlobal> | null = null;
function loadTwitch(): Promise<TwitchGlobal> {
  if (window.Twitch?.Player) return Promise.resolve(window.Twitch);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => (window.Twitch ? resolve(window.Twitch) : reject(new Error('twitch_unavailable')));
    s.onerror = () => {
      loading = null;
      reject(new Error('twitch_unavailable'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export function TwitchPlayer({ target }: { target: PlayTarget }) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<TwitchEmbed | null>(null);
  const [status, setStatus] = useState<RendererStatus>('loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    let nudge: ReturnType<typeof setInterval> | undefined;
    const report = (st: RendererStatus, err?: string) => {
      if (!alive) return;
      setStatus(st);
      const p = player.current;
      let position = 0;
      let duration = 0;
      try {
        if (p && target.twitchVideo) {
          position = p.getCurrentTime() || 0;
          duration = p.getDuration() || 0;
        }
      } catch {
        // the embed is not ready yet
      }
      window.tvbox.report({ key: target.key, status: st, position, duration, error: err });
    };
    report('loading');
    loadTwitch()
      .then((T) => {
        if (!alive || !host.current) return;
        host.current.innerHTML = '';
        // the frame gets its permissions before it starts loading: later changes do not count
        const box = host.current;
        box.appendChild = function <N extends Node>(node: N): N {
          if (node instanceof HTMLIFrameElement) node.allow += `; ${soundAccess('https://player.twitch.tv')}`;
          return Node.prototype.appendChild.call(box, node) as N;
        };
        const p = new T.Player(host.current, {
          width: '100%',
          height: '100%',
          ...(target.twitchVideo ? { video: `v${target.twitchVideo}`, time: target.startAt ? `${Math.floor(target.startAt)}s` : undefined } : { channel: target.twitchChannel }),
          // the page TVBox draws in (127.0.0.1 / localhost while developing)
          parent: [location.hostname],
          autoplay: true,
          muted: false,
        });
        player.current = p;
        const on = (e: string, cb: () => void) => p.addEventListener(T.Player[e] ?? e, cb);
        // the embed often gets ready and then waits for a press (it is under our splash), sometimes without
        // telling that it is ready: press until it plays
        let presses = 0;
        const stopNudge = () => clearInterval(nudge);
        nudge = setInterval(() => {
          if (!alive || ++presses > 40) return stopNudge();
          try {
            p.play();
          } catch {
            // not ready yet
          }
        }, 1500);
        on('READY', () => {
          try {
            p.setMuted(false);
            p.setVolume(1);
          } catch {
            // ignore
          }
        });
        on('PLAYING', () => {
          stopNudge();
          report('playing');
        });
        on('PLAY', () => report('playing'));
        on('PAUSE', () => {
          stopNudge();
          report('paused');
        });
        on('ENDED', () => report('ended'));
        on('OFFLINE', () => {
          stopNudge();
          // a channel that is not live: the embed shows its own offline screen
          setError('offline');
          report('error', 'twitch_offline');
        });
        on('ONLINE', () => setError(null));
        on('PLAYBACK_BLOCKED', () => {
          // autoplay with sound refused: start muted rather than not at all
          try {
            p.setMuted(true);
            p.play();
          } catch {
            // ignore
          }
        });
        // a past broadcast: the remote shows where we are
        if (target.twitchVideo)
          timer = setInterval(() => {
            try {
              if (!p.isPaused()) report('playing');
            } catch {
              // ignore
            }
          }, 2000);
      })
      .catch(() => {
        setError('unavailable');
        report('error', 'twitch_unavailable');
      });
    const off = window.tvbox.onCommand((c: PlayerCommand) => {
      const p = player.current;
      if (!p) return;
      try {
        if (c.type === 'toggle') (p.isPaused() ? p.play() : p.pause());
        else if (c.type === 'play') p.play();
        else if (c.type === 'pause' || c.type === 'stop') {
          clearInterval(nudge);
          p.pause();
        }
        else if (c.type === 'seek' && target.twitchVideo) p.seek(Math.max(0, c.position));
      } catch {
        // ignore
      }
    });
    return () => {
      alive = false;
      clearInterval(timer);
      clearInterval(nudge);
      off();
      try {
        player.current?.pause();
      } catch {
        // ignore
      }
      player.current = null;
      if (host.current) host.current.innerHTML = '';
    };
  }, [target.key, target.twitchChannel, target.twitchVideo, target.startAt]);

  return (
    <div className="relative h-full w-full bg-black">
      <div ref={host} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />
      {status === 'loading' && !error && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-6 bg-black">
          <svg viewBox="0 0 24 28" className="h-[6rem] w-[6rem] animate-pulse-dot fill-[#9146ff]">
            <path d="M2 0 0 5v19h6v4h3l4-4h5l6-6V0H2Zm20 17-4 4h-5l-4 4v-4H4V2h18v15Zm-4-11h-2v6h2V6Zm-6 0h-2v6h2V6Z" />
          </svg>
          <p className="text-[2rem] font-extrabold">{target.title}</p>
        </div>
      )}
      {error === 'unavailable' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black text-center">
          <p className="text-[2.2rem] font-extrabold">Twitch не открылся</p>
          <p className="text-[1.3rem] text-fg-muted">Нет связи с twitch.tv — проверьте интернет на этом компьютере</p>
        </div>
      )}
    </div>
  );
}
