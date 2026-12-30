import type { AppsState, IndexerSettings, IndexerStatus, YoutubeState } from './features';
import type { SkipSegment, SponsorSkipMode } from './sponsor';
// ---------------------------------------------------------------------------
// Users & roles
// ---------------------------------------------------------------------------

export type Role = 'owner' | 'guest' | 'device';

export interface User {
  tvId?: string;
  /** TVBox account id */
  id: string;
  /** Google e-mail ('' for login/password accounts) */
  email: string;
  username?: string;
  name: string;
  picture?: string;
  /** Role in the current home (owner / guest); 'device' for a TV */
  role: Role;
  /** The home (one TV and its people) this session works with; null — not in any home yet */
  homeId?: string | null;
  homeName?: string;
  /** Every home the account belongs to (to switch between them) */
  homes?: HomeSummary[];
  /** Administrator of the whole server (approves new accounts) */
  admin?: boolean;
}

/** A home: one TV and the people who may use it. Homes on one server never see each other. */
export interface HomeSummary {
  id: string;
  name: string;
  role: 'owner' | 'guest';
}

/** Who may create an account on the server. */
export type RegistrationMode = 'open' | 'approval' | 'closed';

export type AccountRole = 'owner' | 'guest' | 'pending';

/** What the account owner sees about their own account. */
export interface AccountInfo {
  id: string;
  name: string;
  username?: string;
  hasPassword: boolean;
  google?: { email: string; picture?: string };
  role: AccountRole;
  createdAt: number;
}

/** What the TVBox owner sees in the admin list. */
export interface AccountSummary {
  id: string;
  name: string;
  username?: string;
  email?: string;
  role: AccountRole;
  createdAt: number;
  lastSeenAt?: number;
}

// ---------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------

export type PlayerSource = 'none' | 'youtube' | 'local' | 'torrent' | 'url' | 'webrtc' | 'music' | 'iptv' | 'twitch' | 'android';
export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

/** What the remote asks the TV to play. */
export interface PlayRequest {
  source: 'youtube' | 'local' | 'torrent' | 'url' | 'music' | 'iptv' | 'twitch';
  /** Twitch channel login (source: 'twitch'; or a twitch.tv link in `url`) */
  channel?: string;
  /** TV channel (source: 'iptv') */
  channelId?: string;
  /** Track of a connected music service (source: 'music') */
  track?: MusicTrack;
  /** YouTube link / direct http(s) media URL */
  url?: string;
  /** Absolute path of a file on the TV PC */
  path?: string;
  /** Catalog item id */
  mediaId?: string;
  torrentId?: string;
  fileIndex?: number;
  title?: string;
  /** Resume position in seconds (TV resumes from saved progress if omitted) */
  startAt?: number;
}

export interface QueueItem {
  id: string;
  title: string;
  request: PlayRequest;
  /** Who added it (guest jukebox: the name a guest typed) */
  by?: string;
}

export interface PlayerState {
  source: PlayerSource;
  status: PlayerStatus;
  title: string;
  subtitle?: string;
  poster?: string;
  backdrop?: string;
  duration: number;
  position: number;
  /** System (OS) volume, 0..1 */
  volume: number;
  muted: boolean;
  fullscreen: boolean;
  mediaId?: string;
  error?: string;
  queue: QueueItem[];
  /** Subtitle tracks available for the current item */
  subtitles?: { id: string; label: string }[];
  subtitleId?: string | null;
  /** Audio tracks (dubs) of the current file */
  audioTracks?: { index: number; label: string }[];
  audioIndex?: number;
  /** Music: artist / album line and repeat mode */
  artist?: string;
  album?: string;
  repeat?: RepeatMode;
  /** Can go to the previous track */
  hasPrevious?: boolean;
  /** Something follows: the queue, or the next episode of the series */
  hasNext?: boolean;
  /** An ad the author cut into the video is playing right now: offer "Skip" (SKIP_SEGMENT) */
  skip?: SkipSegment;
  updatedAt: number;
}

export type RepeatMode = 'off' | 'all' | 'one';

export const EMPTY_PLAYER_STATE: PlayerState = {
  source: 'none',
  status: 'idle',
  title: '',
  duration: 0,
  position: 0,
  volume: 0.5,
  muted: false,
  fullscreen: true,
  queue: [],
  updatedAt: 0,
};

// ---------------------------------------------------------------------------
// Media library
// ---------------------------------------------------------------------------

export type MediaKind = 'movie' | 'episode' | 'video' | 'audio' | 'photo';

export interface MediaItem {
  id: string;
  kind: MediaKind;
  /** Display title. For episodes: the show title. */
  title: string;
  /** Group key for series (all episodes of one show share it) */
  showKey?: string;
  episodeTitle?: string;
  season?: number;
  episode?: number;
  year?: number;
  path: string;
  origin: 'local' | 'torrent';
  /** Torrent infoHash if the file came from a torrent */
  torrentId?: string;
  poster?: string;
  backdrop?: string;
  overview?: string;
  rating?: number;
  genres?: string[];
  tmdbId?: number;
  tmdbType?: 'movie' | 'tv';
  size?: number;
  addedAt: number;
  /** Watch progress */
  position?: number;
  duration?: number;
  watchedAt?: number;
}

export interface TmdbResult {
  id: number;
  type: 'movie' | 'tv';
  title: string;
  originalTitle?: string;
  year?: number;
  overview?: string;
  poster?: string;
  backdrop?: string;
  rating?: number;
}

// ---------------------------------------------------------------------------
// Torrents
// ---------------------------------------------------------------------------

export type TorrentStatus = 'metadata' | 'checking' | 'downloading' | 'done' | 'error';

export interface TorrentFileInfo {
  index: number;
  name: string;
  length: number;
  progress: number;
  playable: boolean;
  preparation?: 'waiting' | 'queued' | 'encoding' | 'ready' | 'failed';
  preparedPercent?: number;
}

export interface TorrentInfo {
  id: string;
  name: string;
  progress: number;
  downloadSpeed: number;
  uploadSpeed: number;
  peers: number;
  size: number;
  downloaded: number;
  status: TorrentStatus;
  error?: string;
  files: TorrentFileInfo[];
  addedAt: number;
  /** Seconds until done (estimate) */
  eta?: number;
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface GuestEntry {
  email: string;
  name?: string;
  addedAt: number;
}

export interface AdminState {
  /** Google e-mails invited to the current home */
  guests: GuestEntry[];
  /** Members of the current home (+ accounts waiting for approval, for the server admin) — kept for TVBox ≤ 3.1 remotes */
  accounts: AccountSummary[];
  dictatorMode: boolean;
  /** Registration is not closed */
  registrationOpen: boolean;
  /** The current home (for its owner) */
  home?: HomeAdmin | null;
  /** People of the current home */
  members?: AccountSummary[];
  /** Server administration (only for the server admin) */
  server?: ServerAdmin | null;
}

export interface HomeAdmin {
  id: string;
  name: string;
  /** Invitation code: whoever opens /join/<code> joins as a guest */
  inviteCode: string;
  inviteUrl: string;
  tvName?: string;
}

export interface ServerAdmin {
  registration: RegistrationMode;
  /** Accounts waiting for approval */
  pending: AccountSummary[];
  accounts: (AccountSummary & { admin?: boolean; homes: string[] })[];
  homes: { id: string; name: string; owners: string[]; members: number; tvName?: string; tvOnline: boolean; createdAt: number }[];
}

/** Public info about an invitation (shown before signing in). */
export interface InviteInfo {
  homeName: string;
  ownerName: string;
}

// ---------------------------------------------------------------------------
// Idle screen / widgets
// ---------------------------------------------------------------------------

export type WidgetType =
  | 'clock'
  | 'weather'
  | 'continue'
  | 'recent'
  | 'qr'
  | 'api'
  | 'custom';

export interface WidgetConfig {
  id: string;
  type: WidgetType;
  title?: string;
  enabled: boolean;
  /** Grid size on the 12x6 idle-screen grid */
  w: number;
  h: number;
  /** API widget: URL returning JSON or text, optional dot-path to the value */
  apiUrl?: string;
  apiPath?: string;
  apiRefreshSec?: number;
  /** Custom widget */
  html?: string;
  css?: string;
  js?: string;
}

export type ScreensaverKind = 'off' | 'black' | 'clock' | 'wallpaper' | 'media';

/**
 * Picture or video for the screensaver: an http(s) URL, a file uploaded to the TV
 * (tvbox-file:<name>) or a YouTube video / playlist (src = the link).
 */
export interface ScreensaverItem {
  id: string;
  type: 'image' | 'video' | 'youtube';
  src: string;
  name?: string;
  /** Small preview for the remote (data: URL made by the TV, or an image URL) */
  thumb?: string;
}

/** Background of the TVBox home screen */
export type HomeBackground = 'auto' | 'image' | 'plain';

export interface IdleSettings {
  widgets: WidgetConfig[];
  weatherCity: string;
  screensaver: ScreensaverKind;
  screensaverMinutes: number;
  /** For 'media' */
  screensaverMedia?: ScreensaverItem[];
  /** Seconds per picture */
  screensaverInterval?: number;
  screensaverShuffle?: boolean;
  /** Show a small clock over pictures/videos */
  screensaverClock?: boolean;
  /** Mute screensaver videos */
  screensaverMuted?: boolean;
  /** auto – art of what was watched last, image – `wallpaper`, plain – no picture */
  homeBackground?: HomeBackground;
  /** Home screen picture: http(s) URL or tvbox-file:<name> */
  wallpaper?: string;
  /** Preview of the uploaded wallpaper for the remote */
  wallpaperThumb?: string;
}

export const DEFAULT_WIDGETS: WidgetConfig[] = [
  { id: 'clock', type: 'clock', enabled: true, w: 7, h: 2 },
  { id: 'weather', type: 'weather', enabled: true, w: 5, h: 2 },
  { id: 'continue', type: 'continue', enabled: true, w: 9, h: 2 },
  { id: 'qr', type: 'qr', enabled: true, w: 3, h: 2 },
  { id: 'recent', type: 'recent', enabled: true, w: 12, h: 2 },
];

export const DEFAULT_IDLE_SETTINGS: IdleSettings = {
  widgets: DEFAULT_WIDGETS,
  weatherCity: 'Belgrade',
  screensaver: 'clock',
  screensaverMinutes: 10,
  screensaverMedia: [],
  screensaverInterval: 20,
  screensaverShuffle: true,
  screensaverClock: true,
  screensaverMuted: true,
};

// ---------------------------------------------------------------------------
// TV settings (editable from the remote by the owner)
// ---------------------------------------------------------------------------

export interface DirectInfo {
  loopback?: { port: number; instance: string };
  /** ws addresses of the TV in the home network, best first */
  urls: string[];
  ticket: string;
  exp: number;
}

export interface TvSettings {
  tmdbApiKey: string;
  mediaDirs: string[];
  downloadDir: string;
  autostart: boolean;
  /** Language for TMDb metadata, e.g. ru-RU */
  language: string;
  /** Torrent search for the catalog (Jackett / Prowlarr) */
  indexer?: IndexerSettings | null;
  /** Built-in trackers switched off by the user (ids) */
  trackersOff?: string[];
  /** Read-only info reported by the TV */
  indexerStatus?: IndexerStatus;
  youtubeSignedIn?: boolean;
  version?: string;
  /** Ads inside videos (SponsorBlock): never / offer a button / skip by themselves */
  sponsorSkip?: SponsorSkipMode;
  /** Size of the TVBox interface on the TV, 0.6…2 (1 — as designed for a 1080p TV) */
  uiScale?: number;
  /** Where TVBox lives: the whole PC becomes a TV box, or just a window on a second screen */
  displayMode?: DisplayMode;
  /** Second-screen mode: the display TVBox opens on (id from the TV's list) */
  displayId?: number;
  /** Read-only: screens connected to the TV PC */
  displays?: DisplayInfo[];
  /** A physical output, never the Windows default/communications alias. */
  audioOutput?: { id: string; label: string } | null;
  audioOutputs?: { id: string; label: string }[];
  audioStatus?: 'ready' | 'no_screen' | 'no_output' | 'failed';
  audioDefault?: string;
  audioCurrent?: string;
  independentVolume?: number;
  independentMuted?: boolean;
  /** the remote already steers the Windows volume of the output (the old in-app level was taken over) */
  independentDevice?: boolean;
  /** Phones on the same Wi-Fi control the TV directly, not through the internet server */
  lanDirect?: boolean;
  /** Read-only: the direct link is listening (port), how many phones use it */
  lanDirectInfo?: { port: number; clients: number; urls: string[] } | null;
  /** Read-only: 'local' — no internet server, the TV serves the remote to its home network */
  server?: { mode: 'cloud' | 'local'; url: string };
}

/**
 * appliance — TVBox is the whole computer: full screen on the main display, starts with Windows,
 *             steps aside only for programs started from the remote.
 * screen    — the PC stays a PC: TVBox opens full screen on another display (the TV on HDMI),
 *             the main monitor, mouse and keyboard stay free for work.
 */
export type DisplayMode = 'appliance' | 'screen' | 'independent';

export interface DisplayInfo {
  id: number;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

// ---------------------------------------------------------------------------
// Filesystem browser
// ---------------------------------------------------------------------------

export type FsEntryKind = 'dir' | 'video' | 'audio' | 'image' | 'torrent' | 'app' | 'other';

export interface FsEntry {
  name: string;
  path: string;
  kind: FsEntryKind;
  size?: number;
  modifiedAt?: number;
}

export interface FsListResult {
  path: string;
  parent: string | null;
  entries: FsEntry[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Presence / auth
// ---------------------------------------------------------------------------

export interface PresenceInfo {
  televisions?: { id: string; name: string; online: boolean }[];
  tvId?: string;
  tvConnected: boolean;
  tvName?: string;
  tvVersion?: string;
  remotes: { name: string; role: Role }[];
}

export interface AuthPayload {
  tvId?: string;
  /** Session token issued by the backend (preferred) */
  token?: string;
  /** Raw Google ID token (web sign-in, exchanged for a session) */
  idToken?: string;
  /** Legacy static device token from .env */
  deviceToken?: string;
  /** App version of the connecting client (TV reports it) */
  version?: string;
  /** Invitation code to a home (signing in with Google from an invitation link) */
  invite?: string;
}

export interface AuthResult {
  ok: boolean;
  user?: User;
  isTv?: boolean;
  /** Fresh session token (returned when signing in with a Google ID token) */
  token?: string;
  error?: string;
}

export type LinkKind = 'tv' | 'remote';

export interface LinkStartPayload {
  move?: boolean;
  kind: LinkKind;
  name?: string;
}

export interface LinkStartResult {
  ok: boolean;
  code?: string;
  url?: string;
  expiresAt?: number;
  error?: string;
}

export interface LinkInfoResult {
  existing?: boolean;
  ok: boolean;
  kind?: LinkKind;
  name?: string;
  error?: string;
}

export interface LinkDonePayload {
  token: string;
}

/** Snapshot sent to a remote right after it authenticates. */
export interface SyncPayload {
  /** The session's user (role and home may change while connected) */
  user?: User;
  presence: PresenceInfo;
  player: PlayerState;
  catalog: MediaItem[];
  torrents: TorrentInfo[];
  idle: IdleSettings | null;
  admin: AdminState | null;
  apps?: AppsState | null;
  youtube?: YoutubeState | null;
  /** Guest jukebox of this home (null — off) */
  party?: PartyState | null;
}

// ---------------------------------------------------------------------------
// Guest jukebox ("party mode")
// ---------------------------------------------------------------------------

/**
 * Guests scan a QR code on the TV and add songs / videos to the common queue from a small web
 * page: no account, no app, no access to anything else (they can't skip, pause or see settings).
 */
export interface PartyState {
  code: string;
  /** Page guests open: <server>/party/<code> */
  url: string;
  since: number;
  /** Songs / videos a single guest may have waiting in the queue */
  perGuest: number;
}

/** What the guest page shows. */
export interface PartyInfo {
  homeName: string;
  tvOnline: boolean;
  nowPlaying: { title: string; subtitle?: string; poster?: string; source: PlayerSource; status: PlayerStatus } | null;
  queue: { id: string; title: string; by?: string }[];
  /** The home has a music server connected: guests can search it */
  music: boolean;
}

export interface PartyAddPayload {
  /** The guest's name (shown next to their songs) */
  name: string;
  /** YouTube link */
  url?: string;
  /** A track from the party music search */
  track?: MusicTrack;
}

export type PowerAction = 'sleep' | 'shutdown' | 'reboot' | 'restart-app';

/** Generic ack shape for request/response events */
export interface Ack<T = undefined> {
  ok: boolean;
  data?: T;
  error?: string;
}

// ---------------------------------------------------------------------------
// Music services (Jellyfin, Subsonic / Navidrome)
// ---------------------------------------------------------------------------

export type MusicSourceKind = 'jellyfin' | 'subsonic';

export interface MusicSource {
  id: string;
  kind: MusicSourceKind;
  name: string;
  url: string;
  username: string;
  /** TVBox account that connected it */
  addedBy?: string;
  ok?: boolean;
  error?: string;
}

export interface MusicTrack {
  /** `${sourceId}:${itemId}` */
  id: string;
  sourceId: string;
  itemId: string;
  title: string;
  artist?: string;
  album?: string;
  albumId?: string;
  duration?: number;
  cover?: string;
  trackNo?: number;
  cached?: boolean;
}

export interface MusicAlbum {
  id: string;
  sourceId: string;
  title: string;
  artist?: string;
  year?: number;
  cover?: string;
  trackCount?: number;
}

export interface MusicArtist {
  id: string;
  sourceId: string;
  name: string;
  cover?: string;
  albumCount?: number;
}

export interface MusicPlaylist {
  id: string;
  sourceId: string;
  title: string;
  cover?: string;
  trackCount?: number;
  duration?: number;
}

export type MusicView = 'albums' | 'artists' | 'playlists' | 'recent' | 'random' | 'tracks';

export interface MusicBrowseResult {
  albums?: MusicAlbum[];
  artists?: MusicArtist[];
  playlists?: MusicPlaylist[];
  tracks?: MusicTrack[];
  hasMore?: boolean;
}

export interface MusicItemResult {
  title: string;
  subtitle?: string;
  cover?: string;
  tracks: MusicTrack[];
  albums?: MusicAlbum[];
}

export interface MusicCacheInfo {
  bytes: number;
  files: number;
  limitBytes: number;
}

// ---------------------------------------------------------------------------
// Releases / updates
// ---------------------------------------------------------------------------

export type ReleasePlatform = 'windows' | 'android';

export interface ReleaseInfo {
  version: string;
  file: string;
  size: number;
  url: string;
  publishedAt: number;
}

export type ReleasesManifest = Partial<Record<ReleasePlatform, ReleaseInfo>>;

// ---------------------------------------------------------------------------
// System monitor (Ещё → Система, owner only)
// ---------------------------------------------------------------------------

export interface SystemDisk {
  /** C:\ or /home */
  mount: string;
  label?: string;
  total: number;
  free: number;
  /** Healthy / Warning / Unhealthy (Windows storage health), undefined — unknown */
  health?: string;
}

export interface SystemProcess {
  pid: number;
  name: string;
  /** % of the whole CPU (all cores) */
  cpu: number;
  /** bytes */
  memory: number;
  /** It is TVBox itself or a part of Windows: not offered for closing */
  protected?: boolean;
}

export interface SystemWarning {
  level: 'warning' | 'critical';
  /** what it is about: cpu, ram, disk:<mount>, gpu, temp, … */
  key: string;
  text: string;
  /** a fix the remote can offer */
  action?: 'kill-top' | 'clear-music-cache' | 'restart-app';
}

export interface SystemStats {
  at: number;
  host: string;
  os: string;
  uptime: number;
  cpu: { load: number; cores: number; model: string; temp?: number | null };
  ram: { total: number; used: number };
  gpu: { name?: string; load?: number | null; vramTotal?: number | null; vramUsed?: number | null; temp?: number | null } | null;
  /** bytes per second since the last sample */
  net: { down: number; up: number } | null;
  disks: SystemDisk[];
  processes: SystemProcess[];
  warnings: SystemWarning[];
}

// ---------------------------------------------------------------------------
// Twitch
// ---------------------------------------------------------------------------

/** A Twitch channel watched on the TV */
export interface TwitchRecent {
  channel: string;
  title?: string;
  at: number;
}

/** A channel / live stream from the server's Twitch API proxy (official Helix API) */
export interface TwitchChannelInfo {
  login: string;
  name: string;
  live: boolean;
  title?: string;
  game?: string;
  viewers?: number;
  /** live preview or avatar */
  image?: string;
  avatar?: string;
}

// ---------------------------------------------------------------------------
// Android on the TV PC
// ---------------------------------------------------------------------------

export type AndroidPhase = 'unsupported' | 'absent' | 'installing' | 'installed' | 'starting' | 'running' | 'error';

/** What the TV PC can do (Android is heavy: memory, disk, hardware virtualization) */
export interface AndroidHardware {
  ramGb: number;
  freeDiskGb: number;
  cores: number;
  /** ok — the emulator can use hardware acceleration; off — disabled in BIOS / Windows; unknown — not checked yet */
  virtualization: 'ok' | 'off' | 'unknown';
  /** Windows' hypervisor platform can be turned on from TVBox (asks for admin rights, then a restart) */
  canEnableHypervisor?: boolean;
  /** a restart of the PC is needed after turning the hypervisor platform on */
  rebootNeeded?: boolean;
  /** less memory than Android needs to run comfortably next to TVBox */
  weak: boolean;
  /** too little memory / disk to run at all */
  blocked?: string;
}

export interface AndroidState {
  phase: AndroidPhase;
  hw?: AndroidHardware;
  /** installing: what is being done, 0…1 */
  step?: string;
  progress?: number;
  /** Android's picture is on the TV right now */
  onScreen: boolean;
  error?: string;
  /** size on disk after installation, GB */
  diskGb?: number;
  /** Android version / image (e.g. "Google TV · Android 14") */
  image?: string;
}

export interface AndroidApp {
  pkg: string;
  name: string;
  /** data: URL — the app's icon (square) */
  icon?: string;
  /** data: URL — the app's TV banner (16:9), when it has one */
  banner?: string;
  /** made for TVs (opens with the remote's arrows) */
  tv?: boolean;
}

/** What an Android app is playing (Spotify, Twitch…), from TVBox's helper inside Android */
export interface AndroidMedia {
  pkg: string;
  app: string;
  title?: string;
  artist?: string;
  album?: string;
  state: 'playing' | 'paused' | 'loading' | 'stopped' | 'error';
  position: number;
  duration: number;
  /** data: URL of the cover */
  art?: string | null;
  artUrl?: string;
  canNext?: boolean;
  canPrevious?: boolean;
  canSeek?: boolean;
}

// ---------------------------------------------------------------------------
// YouTube on the phone (official YouTube Data API through the server)
// ---------------------------------------------------------------------------

export interface YtVideo {
  id: string;
  title: string;
  channelId: string;
  channel: string;
  publishedAt: string;
  thumb: string;
  /** seconds (0 — live / unknown) */
  duration: number;
  views?: number;
  likes?: number;
  comments?: number;
  live?: boolean;
  description?: string;
}

export interface YtChannel {
  id: string;
  title: string;
  avatar?: string;
  subscribers?: number;
}

export interface YtPlaylist {
  id: string;
  title: string;
  /** -1 — unknown (the "liked" list) */
  count: number;
  thumb?: string;
}

export interface YtComment {
  id: string;
  author: string;
  avatar?: string;
  text: string;
  likes: number;
  publishedAt: string;
  replies: number;
}

export interface YtStatus {
  /** the server has the Google Cloud project's keys */
  configured: boolean;
  /** this person's YouTube account is connected */
  connected: boolean;
  channel?: { title?: string; avatar?: string };
  /** the server admin may set the keys from here */
  canSetKeys: boolean;
  /** the address to add to the Google Cloud project as an authorized redirect URI */
  redirectUri: string;
}
