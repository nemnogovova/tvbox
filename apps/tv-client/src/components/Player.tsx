import { useCallback, useEffect, useRef, useState } from 'react';
import { Music2, Pause, Play } from 'lucide-react';
import { formatDuration } from '@tvbox/shared';
import type { PlayerCommand, PlayTarget, RendererReport, RendererStatus } from '../bridge';
import { YouTubePlaceholder } from './YouTubePlayer';
import { TwitchPlayer } from './TwitchPlayer';

/**
 * Video/audio/image player. Direct files use native seeking;
 * transcoded streams (ffmpeg) restart at an offset when seeking.
 */
export function Player({ target }: { target: PlayTarget }) {
  // YouTube is rendered by the main process (a youtube.com page laid over this window)
  if (target.kind === 'youtube') return <YouTubePlaceholder target={target} />;
  if (target.kind === 'image') return <ImageView key={target.key} target={target} />;
  if (target.kind === 'twitch') return <TwitchPlayer key={target.key} target={target} />;
  return <MediaPlayer key={target.key} target={target} />;
}

function ImageView({ target }: { target: PlayTarget }) {
  useEffect(() => {
    window.tvbox.report({ key: target.key, status: 'playing', position: 0, duration: 0 });
  }, [target.key]);
  return (
    <div className="flex h-full w-full items-center justify-center bg-black">
      <img src={target.url} alt="" className="max-h-full max-w-full animate-fade-in object-contain" />
    </div>
  );
}

function MediaPlayer({ target }: { target: PlayTarget }) {
  const ref = useRef<HTMLVideoElement>(null);
  const transcoded = !!target.transcode && !target.url;
  // Video copied by ffmpeg can only start at a keyframe: ask the media server where they are and start there.
  const copyMode = transcoded && /[?&]copy=1/.test(target.transcode!.base);
  const initial = transcoded ? target.startAt || 0 : 0;
  // offset = source time of the stream's 0 (the keyframe); streamStart = what ffmpeg is asked for
  const [offset, setOffset] = useState<number | null>(copyMode && initial > 0.5 ? null : initial);
  const [streamStart, setStreamStart] = useState(initial);
  const wanted = useRef(initial);
  const offsetRef = useRef<number>(initial);
  // every seek restarts the stream, even to the same point (back to 0 from 0 used to do nothing)
  const [seekNo, setSeekNo] = useState(0);
  const seekTo = useCallback(
    (pos: number) => {
      const from = offsetRef.current + (ref.current?.currentTime || 0);
      wanted.current = pos;
      setSeekNo((n) => n + 1);
      if (!copyMode || pos <= 0.5) {
        offsetRef.current = pos;
        setStreamStart(pos);
        return setOffset(pos);
      }
      setOffset(null);
      const url = `${target.transcode!.base.replace('/transcode?', '/seekpoint?')}&start=${pos.toFixed(3)}`;
      void fetch(url)
        .then((r) => r.json() as Promise<{ keyframes?: { pts: number; dts: number }[] }>)
        .then((r) => r.keyframes || [])
        .catch(() => [] as { pts: number; dts: number }[])
        .then((kfs) => {
          if (wanted.current !== pos) return;
          // A copied video can only start at a keyframe; audio starts there too (perfect sync).
          let pick = [...kfs].reverse().find((k) => k.pts <= pos + 0.05) || kfs[0];
          const next = kfs.find((k) => k.pts > pos + 0.05);
          const forward = pos > from + 1;
          if (pick && next && ((forward && pick.pts <= from + 0.5) || (pos - pick.pts > 5 && next.pts - pos < 2.5))) pick = next;
          const start = pick ? pick.pts + 0.01 : pos;
          const origin = pick ? pick.dts : pos;
          offsetRef.current = origin;
          setStreamStart(start);
          setOffset(origin);
        });
    },
    [copyMode, target.transcode],
  );
  useEffect(() => {
    if (offset === null) seekTo(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [subId, setSubId] = useState<string | null>(target.subtitleId ?? null);
  const [osd, setOsd] = useState(true);
  const [status, setStatus] = useState<RendererStatus>('loading');
  /** the first frame is on screen: the picture fades in over the "switching on" card */
  const [started, setStarted] = useState(false);
  /** a TV channel gave up (the main process may still switch to its next stream) */
  const [failed, setFailed] = useState(false);
  const [, force] = useState(0);
  const lastReport = useRef(0);
  const osdTimer = useRef<ReturnType<typeof setTimeout>>();

  const src = target.hls
    ? undefined
    : !transcoded
    ? target.url!
    : offset === null
      ? undefined
      : `${target.transcode!.base}${streamStart > 0 ? `&start=${streamStart.toFixed(3)}` : ''}${seekNo > 0 ? `&n=${seekNo}` : ''}`;

  const position = () => (offset === null || !ref.current ? wanted.current : offset + (ref.current.currentTime || 0));

  const duration = () => {
    const v = ref.current;
    if (transcoded) return target.duration || 0;
    return v && Number.isFinite(v.duration) ? v.duration : target.duration || 0;
  };

  const report = useCallback(
    (extra: Partial<RendererReport> = {}, force = false) => {
      const now = Date.now();
      if (!force && now - lastReport.current < 900) return;
      lastReport.current = now;
      const v = ref.current;
      const st: RendererStatus = extra.status ?? (!v ? 'loading' : v.ended ? 'ended' : v.paused ? 'paused' : v.readyState < 3 ? 'loading' : 'playing');
      window.tvbox.report({ key: target.key, status: st, position: position(), duration: duration(), subtitleId: subId, ...extra });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [target.key, offset, subId],
  );

  const flashOsd = (ms = 3500) => {
    setOsd(true);
    clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => setOsd(false), ms);
  };

  // initial seek for direct files
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const onMeta = () => {
      if (!transcoded && target.startAt && target.startAt > 0) v.currentTime = target.startAt;
      void v.play().catch(() => undefined);
      // a video file that decodes no picture → ask for transcoding
      if (target.kind === 'video') {
        setTimeout(() => {
          if (ref.current && ref.current.videoWidth === 0 && !ref.current.paused) report({ needFallback: true }, true);
        }, 2500);
      }
    };
    v.addEventListener('loadedmetadata', onMeta, { once: true });
    flashOsd(5000);
    return () => v.removeEventListener('loadedmetadata', onMeta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  // TV channels: HLS through hls.js (Chromium has no HLS of its own). A channel that does not
  // start or breaks for good asks the main process for its next stream.
  useEffect(() => {
    const v = ref.current;
    if (!v || !target.hls || !target.url) return;
    let hls: import('hls.js').default | null = null;
    let dead = false;
    let started = false;
    const giveUp = (why: string) => {
      if (dead) return;
      dead = true;
      console.warn('[player] channel failed:', why);
      setFailed(true);
      report({ needFallback: true, status: 'error', error: 'Канал не показывает' }, true);
    };
    const startTimer = setTimeout(() => !started && giveUp('no picture in 15 s'), 15_000);
    const onPlaying = () => (started = true);
    v.addEventListener('playing', onPlaying);
    void import('hls.js').then(({ default: Hls }) => {
      if (dead) return;
      if (!Hls.isSupported()) {
        v.src = target.url!;
        return;
      }
      hls = new Hls({ lowLatencyMode: false, backBufferLength: 30, maxBufferLength: 30, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 3, fragLoadingMaxRetry: 4 });
      let mediaRetried = false;
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRetried) {
          mediaRetried = true;
          hls?.recoverMediaError();
          return;
        }
        giveUp(`${data.type}: ${data.details}`);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => void v.play().catch(() => undefined));
      hls.loadSource(target.url!);
      hls.attachMedia(v);
    });
    return () => {
      dead = true;
      clearTimeout(startTimer);
      v.removeEventListener('playing', onPlaying);
      hls?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.key]);

  // When this player goes away, let go of the stream right now. A removed <video> keeps its HTTP
  // connection open until it is garbage-collected; after a few films the browser's limit of 6
  // connections to the media server was used up and the next video never started (black screen).
  useEffect(() => {
    const v = ref.current;
    return () => {
      if (!v) return;
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {
        // ignore
      }
    };
  }, []);

  // commands from the remote
  useEffect(() => {
    return window.tvbox.onCommand((c: PlayerCommand) => {
      const v = ref.current;
      if (!v) return;
      switch (c.type) {
        case 'toggle':
          if (v.paused) void v.play();
          else v.pause();
          flashOsd();
          break;
        case 'play':
          void v.play();
          flashOsd();
          break;
        case 'pause':
          v.pause();
          flashOsd();
          break;
        case 'stop':
          v.pause();
          break;
        case 'seek': {
          const dur = duration();
          const pos = Math.max(0, dur ? Math.min(dur - 0.5, c.position) : c.position);
          if (transcoded) seekTo(pos);
          else v.currentTime = pos;
          flashOsd();
          setTimeout(() => report({}, true), 50);
          break;
        }
        case 'subtitles':
          setSubId(c.id);
          break;
        case 'audio': {
          const tracks = (v as unknown as { audioTracks?: { length: number; [i: number]: { enabled: boolean } } }).audioTracks;
          if (!transcoded && tracks && tracks.length > c.index) {
            for (let i = 0; i < tracks.length; i++) tracks[i].enabled = i === c.index;
          } else {
            report({ needAudio: c.index }, true);
          }
          break;
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcoded, offset, report]);

  // subtitles: one <track> element at a time
  const sub = target.subtitles?.find((s) => s.id === subId);
  const subSrc = sub && offset !== null ? `${sub.url}${transcoded && offset > 0 ? `&start=${offset.toFixed(3)}` : ''}` : null;
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const apply = () => {
      for (let i = 0; i < v.textTracks.length; i++) v.textTracks[i].mode = subSrc ? 'showing' : 'disabled';
    };
    apply();
    const t = setTimeout(apply, 300);
    report({}, true);
    return () => clearTimeout(t);
  }, [subSrc, report]);

  // periodic report even when no events fire
  useEffect(() => {
    const t = setInterval(() => {
      report();
      force((n) => n + 1);
    }, 1000);
    return () => clearInterval(t);
  }, [report]);

  const onStatus = (s: RendererStatus) => {
    setStatus(s);
    if (s === 'playing') setStarted(true);
    report({ status: s }, true);
  };

  const pos = position();
  const dur = duration();
  const art = target.backdrop || target.poster;

  return (
    <div className="relative h-full w-full bg-black">
      {target.source === 'music' && <MusicScreen target={target} pos={pos} dur={dur} status={status} />}
      {target.kind === 'audio' && target.source !== 'music' && (
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden">
          {art && <img src={art} alt="" className="absolute inset-0 h-full w-full animate-drift object-cover opacity-30 blur-3xl" />}
          <div className="relative flex flex-col items-center gap-8">
            {target.poster ? (
              <img src={target.poster} alt="" className="h-[40vh] rounded-3xl shadow-2xl" />
            ) : (
              <div className="flex h-[30vh] w-[30vh] items-center justify-center rounded-[3rem] bg-ink-800 text-ember">
                <Music2 size={120} />
              </div>
            )}
          </div>
        </div>
      )}
      <video
        ref={ref}
        src={src}
        autoPlay
        playsInline
        preload="auto"
        className={target.kind === 'audio' ? 'hidden' : `h-full w-full object-contain transition-opacity duration-700 ease-out ${started ? 'opacity-100' : 'opacity-0'}`}
        onPlaying={() => onStatus('playing')}
        onPause={() => onStatus('paused')}
        onWaiting={() => onStatus('loading')}
        onSeeked={() => report({}, true)}
        onEnded={() => onStatus('ended')}
        onTimeUpdate={() => report()}
        onError={() => {
          const err = ref.current?.error;
          console.warn('[player] media error', err?.code, err?.message);
          if (err?.code === 4 || err?.code === 3) report({ needFallback: true, error: 'Формат не поддерживается' }, true);
          else report({ status: 'error', error: 'Не удалось открыть файл' }, true);
        }}
      >
        {subSrc && <track key={subSrc} kind="subtitles" src={subSrc} default label={sub?.label} />}
      </video>

      {target.kind === 'video' && <Preroll target={target} visible={!started && !failed} />}

      {failed && (
        <div className="absolute inset-0 flex animate-fade-in flex-col items-center justify-center gap-4 bg-black/70 text-center">
          {target.poster && <img src={target.poster} alt="" className="mb-2 h-[6rem] max-w-[14rem] object-contain opacity-80" />}
          <div className="text-[2rem] font-extrabold">{target.title} сейчас не показывает</div>
          <div className="text-[1.2rem] text-fg-muted">Выберите другой канал на пульте</div>
        </div>
      )}

      {/* OSD */}
      {target.source !== 'music' && !failed && <div
        className={`pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-[5vw] pb-[5vh] pt-[16vh] transition-opacity duration-700 ${
          (osd || status !== 'playing' || target.kind === 'audio') && (started || target.kind === 'audio') ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="flex items-end gap-6">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-white/10 backdrop-blur">
            {status === 'loading' ? (
              <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-white/20 border-t-ember" />
            ) : status === 'playing' ? (
              <Play size={30} fill="currentColor" />
            ) : (
              <Pause size={30} fill="currentColor" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            {target.subtitle && <div className="mb-1 text-[1.4rem] font-semibold text-ember">{target.subtitle}</div>}
            <div className="truncate text-[2.6rem] font-extrabold leading-tight">{target.title}</div>
          </div>
        </div>
        {dur > 0 && (
          <div className="mt-6 flex items-center gap-5">
            <span className="tabular w-28 text-[1.3rem] font-semibold text-fg-muted">{formatDuration(pos)}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
              <div className="h-full rounded-full bg-ember transition-[width] duration-1000 ease-linear" style={{ width: `${Math.min(100, (pos / dur) * 100)}%` }} />
            </div>
            <span className="tabular w-28 text-right text-[1.3rem] font-semibold text-fg-muted">{formatDuration(dur)}</span>
          </div>
        )}
      </div>}
    </div>
  );
}

/**
 * Between "pressed on the phone" and the first frame: what is coming, calmly — the film's own
 * picture, a channel's logo — never a black screen. Channel by channel it reads like a TV zapping.
 */
function Preroll({ target, visible }: { target: PlayTarget; visible: boolean }) {
  const art = target.backdrop || (target.source !== 'iptv' ? target.poster : undefined);
  const logo = target.source === 'iptv' ? target.poster : undefined;
  return (
    <div className={`pointer-events-none absolute inset-0 overflow-hidden bg-ink-950 transition-opacity duration-700 ease-out ${visible ? 'opacity-100' : 'opacity-0'}`}>
      {art ? (
        <img src={art} alt="" className="absolute inset-0 h-full w-full object-cover opacity-45" style={{ animation: 'kenburns-slow 14s linear forwards' }} />
      ) : (
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_40%,rgba(255,122,69,0.10),transparent_60%)]" />
      )}
      <div className="absolute inset-0 bg-[linear-gradient(0deg,rgba(5,6,10,.95)_0%,rgba(5,6,10,.4)_55%,rgba(5,6,10,.6)_100%)]" />
      <div className="absolute inset-x-[5vw] bottom-[9vh] flex items-end gap-[2vw]" style={{ animation: 'caption-in .8s cubic-bezier(.2,.8,.2,1) both' }}>
        {logo && (
          <div className="flex h-[9rem] w-[9rem] shrink-0 items-center justify-center rounded-[1.6rem] bg-white/[0.94] p-[1.2rem] shadow-2xl">
            <img src={logo} alt="" className="max-h-full max-w-full object-contain" />
          </div>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-[0.8rem] text-[1.3rem] font-semibold text-fg-muted">
            <span className="relative flex h-[0.65rem] w-[0.65rem]">
              <span className="absolute inset-0 animate-ping rounded-full bg-fg/60" />
              <span className="relative h-full w-full rounded-full bg-fg" />
            </span>
            {target.live ? 'Включаем канал' : target.startAt && target.startAt > 30 ? `Продолжаем с ${formatDuration(target.startAt)}` : 'Включаем'}
          </div>
          <div className="mt-[0.8vh] line-clamp-2 text-[3.4rem] font-extrabold leading-[1.05] tracking-[-0.02em]">{target.title}</div>
          {target.subtitle && <div className="mt-[0.8vh] truncate text-[1.4rem] text-fg-muted">{target.subtitle}</div>}
        </div>
      </div>
    </div>
  );
}

function MusicScreen({ target, pos, dur, status }: { target: PlayTarget; pos: number; dur: number; status: RendererStatus }) {
  return (
    <div className="absolute inset-0 overflow-hidden">
      {target.backdrop && <img src={target.backdrop} alt="" className="absolute inset-0 h-full w-full scale-125 animate-drift object-cover opacity-40 blur-[80px]" style={{ animation: 'fade-in 1.4s ease both, drift 60s ease-in-out infinite' }} />}
      <div className="absolute inset-0 bg-gradient-to-br from-black/30 via-black/50 to-black/80" />
      <div className="relative flex h-full items-center gap-[5vw] px-[8vw]">
        <div className="relative aspect-square h-[56vh] shrink-0 overflow-hidden rounded-[2.5rem] bg-ink-800 shadow-[0_40px_120px_-20px_rgba(0,0,0,0.9)]" style={{ animation: 'cover-in .9s cubic-bezier(.2,.8,.2,1) both' }}>
          {target.poster ? (
            <img src={target.poster} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-ember">
              <Music2 size={140} />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1" style={{ animation: 'caption-in 1s cubic-bezier(.2,.8,.2,1) .15s both' }}>
          <div className="mb-4 flex items-center gap-3 text-[1.3rem] font-semibold uppercase tracking-[0.2em] text-ember">
            {status === 'loading' ? (
              <div className="h-6 w-6 animate-spin rounded-full border-[3px] border-white/20 border-t-ember" />
            ) : status === 'playing' ? (
              <Equalizer />
            ) : (
              <Pause size={22} fill="currentColor" />
            )}
            {status === 'paused' ? 'Пауза' : 'Сейчас играет'}
          </div>
          <div className="line-clamp-2 text-[4.2rem] font-extrabold leading-[1.05]">{target.title}</div>
          {target.artist && <div className="mt-4 truncate text-[2.2rem] font-semibold text-white/80">{target.artist}</div>}
          {target.album && <div className="mt-1 truncate text-[1.6rem] text-white/50">{target.album}</div>}
          <div className="mt-[6vh] flex items-center gap-5">
            <span className="tabular w-24 text-[1.3rem] font-semibold text-white/60">{formatDuration(pos)}</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/15">
              <div className="h-full rounded-full bg-ember transition-[width] duration-1000 ease-linear" style={{ width: `${dur ? Math.min(100, (pos / dur) * 100) : 0}%` }} />
            </div>
            <span className="tabular w-24 text-right text-[1.3rem] font-semibold text-white/60">{dur ? formatDuration(dur) : '--:--'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Equalizer() {
  return (
    <span className="flex h-6 items-end gap-[3px]">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="w-[4px] animate-eq rounded-full bg-ember" style={{ animationDelay: `${i * 0.15}s` }} />
      ))}
    </span>
  );
}
