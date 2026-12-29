// Types shared by the Electron main process, the preload script and the renderer.
import type { IdleSettings, MediaItem, PlayerSource, SignalMessage } from '@tvbox/shared';

export interface IceServerLike {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface TranscodeSpec {
  /** Base URL of the transcode endpoint without the &start= parameter */
  base: string;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  /** Base URL; renderer appends &start=<offset> for transcoded streams */
  url: string;
}

export interface PlayTarget {
  key: string;
  kind: 'youtube' | 'video' | 'audio' | 'image' | 'twitch';
  source: Exclude<PlayerSource, 'none' | 'webrtc'>;
  title: string;
  subtitle?: string;
  poster?: string;
  backdrop?: string;
  mediaId?: string;
  videoId?: string;
  /** YouTube playlist the video is played from (the next ones follow on their own) */
  list?: string;
  listIndex?: number;
  /** Direct URL (native seeking) */
  url?: string;
  /** Transcoded stream (seeking restarts ffmpeg at an offset) */
  transcode?: TranscodeSpec;
  /** Transcode to fall back to if the direct URL fails to decode */
  fallback?: TranscodeSpec;
  duration?: number;
  startAt?: number;
  subtitles?: SubtitleTrack[];
  /** subtitles to show from the start (kept when the stream restarts: other audio, lighter quality) */
  subtitleId?: string | null;
  audioTracks?: { index: number; label: string }[];
  audioIndex?: number;
  /** Music track info */
  artist?: string;
  album?: string;
  /** HLS stream (TV channels): played with hls.js */
  hls?: boolean;
  /** A live channel: no length, no seeking */
  live?: boolean;
  channelId?: string;
  /** Twitch (official embedded player): a live channel or a past broadcast */
  twitchChannel?: string;
  twitchVideo?: string;
  /** Poster reference for remotes (music covers live on the TV: "music-cover:<sourceId>:<coverId>") */
  coverRef?: string;
}

export type RendererStatus = 'loading' | 'playing' | 'paused' | 'error' | 'ended';

export interface RendererReport {
  key: string;
  status: RendererStatus;
  position: number;
  duration: number;
  error?: string;
  subtitleId?: string | null;
  /** Direct playback failed — please give me the transcoded variant */
  needFallback?: boolean;
  /** Switching audio natively is impossible — restart with this track */
  needAudio?: number;
}

export type PlayerCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'toggle' }
  | { type: 'seek'; position: number }
  | { type: 'stop' }
  | { type: 'subtitles'; id: string | null }
  | { type: 'audio'; index: number };

export type ConnState = 'connecting' | 'pairing' | 'online' | 'offline' | 'replaced';

export interface TvStatus {
  conn: ConnState;
  serverUrl: string;
  publicUrl: string;
  tvName: string;
  pairing: { code: string; url: string; expiresAt: number } | null;
  paired: boolean;
  moving?: boolean;
  error?: string;
  /** no internet server: this computer serves the remote to the home network */
  local?: boolean;
}

/** How the TVBox page draws itself */
export interface TvUi {
  /** Interface size, 0.6…2 */
  scale: number;
  /** An ordinary window (second-screen mode on a PC with one screen): draw a title bar to drag it */
  windowed: boolean;
  /** Guest jukebox is on: show its QR in the corner */
  party: { url: string; code: string; qr: string } | null;
}

export interface CastState {
  active: boolean;
  label?: string;
  kind?: 'stream' | 'image';
}

/** One picture on the home screen (it is not clickable: everything is picked on the phone). */
export interface HomeCard {
  id: string;
  source: 'continue' | 'youtube' | 'twitch' | 'iptv' | 'music' | 'library' | 'video';
  title: string;
  subtitle?: string;
  /** a 16:9 picture (thumbnail, backdrop, live preview) */
  image?: string;
  /** a square / logo picture (album cover, channel logo, avatar) */
  art?: string;
  /** 0..1 watched */
  progress?: number;
  live?: boolean;
  /** short note on the card: "Новое", "12 тыс. зрителей" */
  note?: string;
  at?: number;
}

export interface HomeFeed {
  /** what was played on this TV, newest first (YouTube, Twitch, channels, music, links) */
  history: HomeCard[];
  /** new videos from the household's YouTube subscriptions */
  youtube: HomeCard[];
  /** Twitch channels watched here that are live right now */
  twitch: HomeCard[];
}

export interface TvBridge {
  moveScreen: (move: boolean) => Promise<void>;
  getStatus: () => Promise<TvStatus>;
  getCatalog: () => Promise<MediaItem[]>;
  getIdle: () => Promise<IdleSettings>;
  getIceServers: () => Promise<IceServerLike[]>;
  getUi: () => Promise<TvUi>;
  onUi: (cb: (u: TvUi) => void) => () => void;
  /** Window buttons in the windowed mode */
  windowAction: (a: 'minimize' | 'maximize' | 'close') => void;
  setServerUrl: (url: string) => Promise<TvStatus>;
  report: (r: RendererReport) => void;
  castState: (s: CastState) => void;
  signal: (event: string, msg: SignalMessage) => void;
  localKey: (key: string) => void;
  onStatus: (cb: (s: TvStatus) => void) => () => void;
  onLoad: (cb: (t: PlayTarget | null) => void) => () => void;
  onCommand: (cb: (c: PlayerCommand) => void) => () => void;
  onCatalog: (cb: (c: MediaItem[]) => void) => () => void;
  onIdle: (cb: (s: IdleSettings) => void) => () => void;
  onSignal: (cb: (p: { event: string; msg: SignalMessage }) => void) => () => void;
  onCastStop: (cb: () => void) => () => void;
  onToast: (cb: (t: { message: string; kind?: string }) => void) => () => void;
  /** The mouse moved (tracked by the main process) */
  onActivity: (cb: () => void) => () => void;
  /** A program is starting from the remote (null when it is on screen / failed) */
  onLaunching: (cb: (a: { name: string; icon?: string } | null) => void) => () => void;
  /** What the home screen shows besides the library (older main process: absent) */
  getHome?: () => Promise<HomeFeed>;
  onHome?: (cb: (h: HomeFeed) => void) => () => void;
}

declare global {
  interface Window {
    tvbox: TvBridge;
  }
}

/**
 * What an embedded player needs so that its sound can go to the chosen output: Chromium shows the
 * list of outputs only to frames that may use a microphone. Real recording is refused in main.ts.
 */
export const soundAccess = (origin: string) => `microphone ${origin}; speaker-selection ${origin}`;
