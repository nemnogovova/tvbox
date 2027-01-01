import { keepAboveTaskbar, showIndependent } from './core/independent-window';
import { app, Menu, Tray, nativeImage, BrowserWindow, clipboard, ipcMain, net, powerSaveBlocker, screen, session, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_IDLE_SETTINGS,
  Events,
  WEBRTC_EVENTS,
  type Ack,
  type ControlCommand,
  type IdleSettings,
  type IndexerSettings,
  type InputEvent,
  type NavKey,
  type TorrentMeta,
  type MediaApplyTmdbPayload,
  type MediaUpdatePayload,
  type MusicSourceAddPayload,
  type MusicView,
  type PowerAction,
  type SignalMessage,
  type TorrentAddPayload,
  type TvSettings,
  type DisplayMode,
  type SponsorSkipMode,
  type PartyState,
  DEFAULT_SERVER_URL,
  type TwitchRecent,
  type AndroidMedia,
  type AndroidApp,
  type AppEntry,
  extractPlayPackage,
  TV_BROADCAST_EVENTS,
} from '@tvbox/shared';
import { ConfigStore, dataDir } from './core/config';
import { TvDatabase } from './core/db';
import { TmdbClient } from './core/tmdb';
import { TorrentEngine } from './core/torrents';
import { Library } from './core/library';
import { startMediaServer, type MediaServer } from './core/media-server';
import { createPlatform } from './platform';
import { Connection } from './core/connection';
import { PlayerController } from './core/player';
import { listDirectory } from './core/filesystem';
import { AD_HOSTS, YouTubeController, navKeyFromKeyboard } from './core/youtube';
import { MusicService, registerMusicRoutes } from './core/music';
import { Updater } from './core/updater';
import { Uploads } from './core/uploads';
import { Previews } from './core/previews';
import { sendFile } from './core/media-server';
import { AppLauncher } from './core/apps';
import { CursorHider } from './core/cursor';
import { CatalogService } from './core/catalog';
import { IndexerClient } from './core/indexer';
import { clampScale, describeDisplays, pickPlacement, windowBounds } from './core/display';
import QRCode from 'qrcode';
import { SystemMonitor } from './core/monitor';
import { IptvService, iptvProxyRoute } from './core/iptv';
import { LOCAL_SERVER, lanAddress, startLocalServer, systemNics, type LocalServer } from './core/local-server';
import { SystemVolume } from './core/system';
import { BuiltinTrackers } from './core/trackers';
import { TvAudio } from './core/tv-audio';
import { DirectServer } from './core/direct';
import { HomeFeedService } from './core/home-feed';
import { AndroidManager, WINDOW_TITLE as ANDROID_WINDOW, defaultRoot as androidRoot } from './core/android';
import type { IptvPlaylist } from '@tvbox/shared';
import type { CastState, RendererReport, TvUi } from '../src/bridge';

import { installFileLog } from './core/log';

installFileLog(dataDir());
process.on('uncaughtException', (err) => console.error('[tv] uncaught', err));
process.on('unhandledRejection', (err) => console.error('[tv] unhandled', err));

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void main();
}

let tray: Tray | null = null;
let win: BrowserWindow | null = null;

function send(channel: string, payload?: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

async function main(): Promise<void> {
  await app.whenReady();
  if (process.platform === 'win32') app.setAppUserModelId('com.nemnogovova.tvbox');
  console.log(`[tv] TVBox ${app.getVersion()} starting (${process.platform}, Electron ${process.versions.electron})`);

  const config = new ConfigStore();
  const db = await TvDatabase.open(dataDir());
  const tmdb = new TmdbClient(config.value.tmdbApiKey, config.value.language);
  const torrents = new TorrentEngine(db, () => {
    fs.mkdirSync(config.value.downloadDir, { recursive: true });
    return config.value.downloadDir;
  }, path.join(dataDir(), 'prepared'));
  const library = new Library(db, tmdb, () => [...config.value.mediaDirs, config.value.downloadDir]);
  const rendererDir = path.join(__dirname, '..', 'dist');
  const server: MediaServer = await startMediaServer(torrents, fs.existsSync(rendererDir) ? rendererDir : null, 8765);
  // everything that touches the OS goes through the platform adapter (Windows, Linux…)
  const platform = createPlatform();
  console.log(`[tv] platform: ${platform.name}${platform.desktop.available ? '' : ` (no desktop control: ${platform.desktop.failure})`}`);
  const independent = () => config.value.displayMode === 'independent';
  // Local mode: no internet server, this computer is the server for its home network (#17)
  let localServer: LocalServer | null = null;
  let localStarting: Promise<void> | null = null;
  const ensureLocal = async (): Promise<void> => {
    if (config.value.serverUrl !== LOCAL_SERVER) {
      const s = localServer;
      localServer = null;
      await s?.close().catch(() => undefined);
      return;
    }
    if (localServer) return;
    localStarting ??= startLocalServer({ dataDir: path.join(dataDir(), 'local-server') })
      .then((s) => {
        localServer = s;
        console.log(`[tv] local server ${s.url}, phones open ${s.publicUrl}`);
      })
      .catch((e) => {
        console.error('[tv] local server failed', e);
        conn.error = `Не удалось запустить сервер на этом компьютере: ${(e as Error).message}`;
      })
      .finally(() => {
        localStarting = null;
      });
    await localStarting;
  };
  const conn = new Connection(config, () => (config.value.serverUrl === LOCAL_SERVER ? localServer?.url ?? null : config.value.serverUrl));
  const startConnection = () => void ensureLocal().then(() => conn.start());
  // Local-first (#17): phones on the same Wi-Fi talk to this TV directly; the internet server only
  // vouches for who they are. In local mode the whole server is here already.
  const direct = new DirectServer((e) => conn.handlerFor(e), (m) => console.log(m));
  const BROADCAST = new Set<string>(TV_BROADCAST_EVENTS);
  conn.mirror = (e, d) => BROADCAST.has(e) && direct.broadcast(e, d);
  const directUrls = () => {
    const ip = lanAddress(systemNics());
    return direct.lan && ip && direct.port ? [`http://${ip}:${direct.port}`] : [];
  };
  const offerDirect = () => conn.emitEvent(Events.DIRECT_OFFER, direct.running ? { urls: directUrls(), key: direct.key, loopback: { port: direct.port, instance: direct.instance } } : { urls: [] });
  const applyDirect = async () => {
    const want = config.value.serverUrl !== LOCAL_SERVER;
    const lan = !!config.value.lanDirect;
    if (direct.running && (!want || direct.lan !== lan)) await direct.stop();
    if (want && !direct.running) {
      try {
        await direct.start(lan ? undefined : 0, lan, new URL(config.value.serverUrl).origin);
      } catch (e) { console.error('[tv] direct link', e); }
    }
    offerDirect();
  };
  conn.on('identity', () => direct.revoke());
  conn.on('online', offerDirect);
  void applyDirect();
  const youtube = new YouTubeController(() => win, db, independent);
  youtube.setSponsorMode(config.value.sponsorSkip || 'button');
  /** Where TVBox is shown: the main screen (appliance) or the TV next to the monitor (second screen). */
  const placement = () => pickPlacement(screen.getAllDisplays(), screen.getPrimaryDisplay().id, config.value.displayMode, config.value.displayId);
  const tvDisplay = () => placement().display;
  const waiting = () => independent() && !placement().fullscreen;
  const outputVolume = process.platform === 'win32' ? new SystemVolume() : undefined;
  const volume = new TvAudio(config, platform.volume, () => waiting() ? null : (tvDisplay().label || ''), () => win?.webContents, outputVolume,
    () => app.getAppMetrics().find((p) => p.serviceName === 'audio.mojom.AudioService')?.pid);
  youtube.on('view', (wc: WebContents) => volume.attach(wc));
  /** What the TVBox page needs to draw itself (interface size). */
  /** Guest jukebox: the QR in the corner of the TV (only while the server can take the guests' songs) */
  let party: (PartyState & { qr: string }) | null = null;
  const ui = (): TvUi => ({
    scale: clampScale(config.value.uiScale ?? 1),
    windowed: !independent() && !placement().fullscreen,
    party: party && conn.status().conn === 'online' ? { url: party.url, code: party.code, qr: party.qr } : null,
  });
  // YouTube videos in the screensaver play in the TVBox page itself: no ads there either
  session.defaultSession.webRequest.onBeforeRequest({ urls: AD_HOSTS }, (_d, cb) => cb({ cancel: true }));
  // embedded players may see the list of sound outputs, never record
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb, details) => cb(perm !== 'media' || details.isMainFrame));
  const desktop = platform.desktop;
  const catalog = new CatalogService(tmdb, () => library.list());
  const indexer = new IndexerClient(() => config.value.indexer, new BuiltinTrackers(() => config.value.trackersOff));
  // catalog info of torrents started from the catalog (title, poster, TMDb id)
  const torrentMeta = new Map<string, TorrentMeta>(Object.entries(db.getJson<Record<string, TorrentMeta>>('torrent:meta') || {}));
  const saveTorrentMeta = () => db.setJson('torrent:meta', Object.fromEntries(torrentMeta));
  const music = new MusicService(db, dataDir());
  registerMusicRoutes(server, music);
  const uploads = new Uploads(dataDir());
  const previews = new Previews(dataDir(), (n) => uploads.resolve(n));
  /** Size pictures are shown at: the TV's screen in physical pixels (at most 4K). */
  const screenPixels = () => {
    const d = tvDisplay();
    const w = Math.round(d.size.width * d.scaleFactor);
    const h = Math.round(d.size.height * d.scaleFactor);
    const k = Math.min(1, 3840 / Math.max(w, 1), 2160 / Math.max(h, 1));
    return { w: Math.max(640, Math.round(w * k)), h: Math.max(360, Math.round(h * k)) };
  };
  server.route('/screensaver-file', async (req, res, url) => {
    const name = url.searchParams.get('n') || '';
    const p = uploads.resolve(name);
    if (!p) return void res.writeHead(404).end();
    // ?v=display: a copy at the screen's size (huge photos decode in an instant instead of seconds)
    if (url.searchParams.get('v') === 'display') {
      const { w, h } = screenPixels();
      const d = await previews.display(name, w, h).catch(() => null);
      if (d) return sendFile(req, res, d);
    }
    sendFile(req, res, p);
  });
  // updates come from the internet server even in local mode, whenever there is internet
  const updater = new Updater(() => (config.value.serverUrl === LOCAL_SERVER ? DEFAULT_SERVER_URL : config.value.serverUrl));
  const monitor = new SystemMonitor(dataDir());
  const iptv = new IptvService(dataDir(), fetch, {
    get: () => db.getJson<IptvPlaylist[]>('iptv:playlists') || [],
    set: (list) => db.setJson('iptv:playlists', list),
  }, {
    get: () => db.getJson<string>('iptv:country') || null,
    set: (c) => db.setJson('iptv:country', c),
  });
  server.route('/iptv', iptvProxyRoute(server.base));

  const player = new PlayerController({
    library,
    torrents,
    server,
    volume,
    youtube,
    music,
    send,
    setFullscreen: (v) => {
      if (!win || independent()) return true;
      const next = v ?? !win.isFullScreen();
      win.setFullScreen(next);
      return next;
    },
    torrentMeta: (id) => torrentMeta.get(id.toLowerCase()),
    iptv,
  });

  // ------------------------------------------------------------------ app launcher
  const nativeHwnd = (): string | null => {
    if (!win || win.isDestroyed()) return null;
    const b = win.getNativeWindowHandle();
    return b.length >= 8 ? b.readBigUInt64LE(0).toString() : b.readUInt32LE(0).toString();
  };
  let wasFullscreen = placement().fullscreen;
  /**
   * TVBox back in front, over anything — an error box, a program that grabbed the foreground.
   * Windows only lets the foreground window hand the focus over, so TVBox becomes topmost for a
   * moment (that always wins), takes the focus, then is an ordinary window again.
   */
  let topmostTimer: NodeJS.Timeout | null = null;
  /** The whole window fades (Windows: a layered window) — TVBox never pops in or out of the screen. */
  let fadeTimer: NodeJS.Timeout | null = null;
  const fadeWindow = (to: number, ms: number, done?: () => void) => {
    if (fadeTimer) clearInterval(fadeTimer);
    fadeTimer = null;
    if (!win || win.isDestroyed()) return;
    const w = win;
    const from = w.getOpacity();
    const start = Date.now();
    fadeTimer = setInterval(() => {
      if (w.isDestroyed()) return fadeTimer && clearInterval(fadeTimer);
      const k = Math.min(1, (Date.now() - start) / ms);
      // ease-out: quick at first, settling softly
      w.setOpacity(from + (to - from) * (1 - (1 - k) ** 3));
      if (k >= 1) {
        if (fadeTimer) clearInterval(fadeTimer);
        fadeTimer = null;
        done?.();
      }
    }, 16);
  };
  const showTvbox = () => {
    if (!win || win.isDestroyed()) return;
    if (independent()) {
      if (!waiting()) {
        showIndependent(win, tvDisplay().bounds);
      }
      return;
    }
    if (topmostTimer) clearTimeout(topmostTimer);
    win.setAlwaysOnTop(true, 'screen-saver');
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) {
      // coming back from a program: fade in over it instead of cutting in
      win.setOpacity(0);
      win.show();
      fadeWindow(1, 420);
    } else if (win.getOpacity() < 1) fadeWindow(1, 300);
    if (wasFullscreen && !win.isFullScreen()) win.setFullScreen(true);
    win.moveTop();
    win.focus();
    win.webContents.focus();
    topmostTimer = setTimeout(() => {
      topmostTimer = null;
      if (win && !win.isDestroyed() && !covering) win.setAlwaysOnTop(false);
    }, 1200);
  };
  /** while a program starts, TVBox's "starting…" screen stays over everything */
  let covering = false;
  const apps = new AppLauncher(desktop, db, nativeHwnd, showTvbox, platform.apps, independent, {
    // next to a monitor: programs belong to TVBox's screen and sound, not to the PC's
    screen: () => {
      const { display, fullscreen } = placement();
      if (process.platform !== 'win32' || !fullscreen || display.id === screen.getPrimaryDisplay().id) return null;
      const b = display.bounds;
      return screen.dipToScreenPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
    },
    sound: (exe, release) => volume.program(exe, release),
  });
  apps.on('cover', (on: boolean) => {
    if (!win || win.isDestroyed()) return;
    covering = on;
    if (on) {
      if (player.isPlaying) void player.control({ type: 'PAUSE' });
      win.setAlwaysOnTop(true, 'screen-saver');
    } else {
      if (independent()) showTvbox();
      else win.setAlwaysOnTop(false);
      send('tv:launching', null);
    }
  });
  apps.on('hide-tvbox', () => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    // a program is ready full screen on the TV: pause what TVBox was playing and step aside —
    // hidden at once, without the minimize animation (no flash of the desktop)
    if (player.isPlaying) void player.control({ type: 'PAUSE' });
    covering = false;
    win.setAlwaysOnTop(false);
    wasFullscreen = win.isFullScreen() || wasFullscreen;
    // the program is already full screen behind: TVBox dissolves into it
    const w = win;
    fadeWindow(0, 380, () => {
      if (w.isDestroyed() || covering) return w.setOpacity(1);
      w.hide();
      w.setOpacity(1);
    });
  });
  // ------------------------------------------------------------------ Android (Google TV in the emulator)
  const androidWindow = async () => (await desktop.windows().catch(() => [])).find((w) => w.title === ANDROID_WINDOW);
  const android = new AndroidManager({
    root: androidRoot(),
    fetch: (url, init) => net.fetch(url, init as RequestInit),
    get: <T>(k: string) => db.getJson<T>(k),
    set: (k, v) => db.setJson(k, v),
    isOnScreen: async () => !!(await androidWindow())?.fg,
    showWindow: async () => {
      const w = await androidWindow();
      if (!w) return false;
      if (player.isPlaying) void player.control({ type: 'PAUSE' });
      await apps.focus(w.hwnd);
      return true;
    },
    showTvbox: () => void apps.focus('tvbox'),
    helperApk: app.isPackaged ? path.join(process.resourcesPath, 'android', 'tvbox-helper.apk') : path.join(__dirname, '..', 'resources', 'tvbox-helper.apk'),
  });
  // what Android apps play is TVBox's "now playing" (the remote's buttons drive it)
  android.on('media', (m: AndroidMedia | null) => player.setExternal(m ? { media: m, control: (a, sec) => void android.mediaControl(a, sec) } : null));
  android.on('state', (st) => conn.emitEvent(Events.ANDROID_STATE, st));
  // letters adb can not type (Cyrillic…): the PC clipboard, and scrcpy pastes it into Android
  android.on('paste', async (text: string) => {
    const w = await androidWindow();
    if (!w) return;
    clipboard.writeText(text);
    await desktop.focus(w.hwnd);
    desktop.key('v', ['ctrl']);
  });
  /** Android's picture is the program in front */
  const androidInFront = () => apps.getState().windows.some((w) => w.foreground && w.title === ANDROID_WINDOW);
  apps.on('launching', (a: { name: string; icon?: string }) => send('tv:launching', a));
  apps.on('launched', () => send('tv:launching', null));
  apps.on('launch-failed', (name: string) => {
    send('tv:launching', null);
    toast(`«${name}» не открылся`, 'warning');
  });

  // ------------------------------------------------------------------ cursor
  const tvboxInFront = () => {
    if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return false;
    return apps.available ? apps.getState().tvboxForeground || win.isFocused() : true;
  };
  const cursor = new CursorHider(
    () => win,
    () => [win?.webContents, youtube.webContents].filter((x): x is WebContents => !!x && !x.isDestroyed()),
    tvboxInFront,
    () => send('tv:activity'),
  );
  youtube.on('attached', () => cursor.nudge());

  const getIdle = (): IdleSettings => ({ ...DEFAULT_IDLE_SETTINGS, ...(db.getJson<Partial<IdleSettings>>('idle') || {}) });
  /** Uploaded files the idle screen uses (screensaver media + home background). */
  const idleFiles = (idle: IdleSettings): string[] =>
    [...(idle.screensaverMedia || []).map((m) => m.src), idle.wallpaper || '']
      .filter((src) => src.startsWith('tvbox-file:'))
      .map((src) => src.slice('tvbox-file:'.length));

  const applyAutostart = () => {
    if (!app.isPackaged) return;
    app.setLoginItemSettings({ openAtLogin: config.value.autostart, args: ['--autostart'] });
  };
  applyAutostart();

  // ------------------------------------------------------------------ broadcasting
  const pushCatalog = () => {
    const list = library.list();
    conn.emitEvent(Events.CATALOG, list);
    send('tv:catalog', list);
  };
  const pushAll = () => {
    pushCatalog();
    conn.emitEvent(Events.TORRENTS, torrents.list());
    conn.emitEvent(Events.IDLE, getIdle());
    conn.emitEvent(Events.PLAYER_STATE, player.state());
  };
  const toast = (message: string, kind: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    conn.emitEvent(Events.TOAST, { message, kind });
    send('tv:toast', { message, kind });
    youtube.toast(message);
  };

  player.notify = (message, kind) => toast(message, kind);
  // Twitch channels watched here: every phone sees the same "recent" list
  player.onTwitch = (channel, title) => {
    const list = (db.getJson<TwitchRecent[]>('twitch:recent') || []).filter((r) => r.channel !== channel);
    db.setJson('twitch:recent', [{ channel, title: title && title !== channel ? title : undefined, at: Date.now() }, ...list].slice(0, 30));
  };
  conn.handle(Events.ANDROID_GET, async () => ok(await android.refresh()));
  conn.handle(Events.ANDROID_APPS, async () => ok(await android.apps()));
  conn.handle(Events.ANDROID_INSTALL, (p) => {
    // long (a gigabyte to download): progress comes as ANDROID_STATE
    void android.install(p.force === true).then((r) => {
      if (r.ok) toast('Android установлен — откройте его с пульта', 'info');
      else if (r.error !== 'cancelled') toast(`Android не установился: ${r.error}`, 'warning');
    });
    return ok();
  });
  conn.handle(Events.ANDROID_UNINSTALL, () => android.uninstall());
  conn.handle(Events.ANDROID_HYPERVISOR, () => android.enableHypervisor());
  conn.handle(Events.ANDROID_OPEN, (p) => android.open({ pkg: typeof p.pkg === 'string' ? p.pkg : undefined, search: typeof p.search === 'string' ? p.search.slice(0, 80) : undefined }));
  conn.handle(Events.ANDROID_STOP, () => android.stop());
  conn.handle(Events.ANDROID_KEY, (p) => {
    const k = String(p.key || '');
    if (k === 'tvbox') {
      android.hide();
      return ok();
    }
    return android.key(k) ? ok() : { ok: false, error: 'bad_key' };
  });
  conn.handle(Events.TWITCH_RECENT, () => ok(db.getJson<TwitchRecent[]>('twitch:recent') || []));
  library.on('changed', pushCatalog);
  library.on('tmdb-error', (msg: string) => toast(msg, 'error'));
  torrents.on('update', (list) => conn.emitEvent(Events.TORRENTS, list));
  torrents.on('done', (_id: string, files: { fullPath: string; name: string; torrentId: string }[]) => {
    for (const f of files) {
      const item = library.addFile(f.fullPath, { origin: 'torrent', torrentId: f.torrentId });
      const meta = torrentMeta.get(f.torrentId.toLowerCase());
      // started from the catalog: we know exactly what it is
      if (item && meta && item.tmdbId !== meta.tmdbId && (item.kind === 'movie' || item.kind === 'episode')) {
        void library.applyTmdb(item.id, meta.tmdbId, meta.type, false).catch(() => undefined);
      }
    }
    if (files[0]) toast(`Загрузка завершена: ${files.length > 1 ? `${files.length} файлов` : files[0].name}`, 'success');
  });
  torrents.on('autoplay', (id: string, idx: number) => void player.autoplayTorrent(id, idx));

  // the home screen: what was played here + what is new (YouTube subscriptions, Twitch live)
  const home = new HomeFeedService({
    get: (k) => db.getJson(k) ?? undefined,
    set: (k, v) => db.setJson(k, v),
    server: () => {
      const base = config.value.serverUrl === LOCAL_SERVER ? localServer?.url : config.value.serverUrl;
      return base && config.value.token ? { base, token: config.value.token } : null;
    },
    twitchLogins: () => (db.getJson<TwitchRecent[]>('twitch:recent') || []).map((r) => r.channel),
    log: (m) => console.log(m),
  });
  home.on('change', (h) => send('tv:home', h));
  conn.on('online', () => home.start());
  ipcMain.handle('tv:home', () => {
    void home.refresh();
    return home.value;
  });

  let blocker: number | null = null;
  player.on('state', (s) => {
    conn.emitEvent(Events.PLAYER_STATE, s);
    home.played(player.current, s.status === 'playing');
    torrents.setPlaybackActive(player.mediaActive);
    const playing = player.isPlaying;
    if (playing && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
    if (!playing && blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
  });

  conn.on('status', (s) => {
    send('tv:status', s);
    send('tv:ui', ui());
    youtube.setPartyQr(ui().party?.qr || null);
  });
  conn.handle(Events.PARTY, async (p) => {
    const st = p && typeof p.code === 'string' && typeof p.url === 'string' ? (p as unknown as PartyState) : null;
    if (!st) party = null;
    else if (party?.code !== st.code) {
      const svg = await QRCode.toString(st.url, { type: 'svg', margin: 1, color: { dark: '#0b0c10', light: '#ffffff' } });
      party = { ...st, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
    }
    send('tv:ui', ui());
    youtube.setPartyQr(ui().party?.qr || null);
    return { ok: true };
  });
  conn.on('online', () => {
    pushAll();
    conn.emitEvent(Events.APPS_STATE, apps.getState());
    conn.emitEvent(Events.YOUTUBE_STATE, youtube.state);
  });
  apps.on('state', (st) => conn.emitEvent(Events.APPS_STATE, st));
  youtube.on('state', (st) => conn.emitEvent(Events.YOUTUBE_STATE, st));

  // ------------------------------------------------------------------ remote requests
  const ok = <T>(data?: T): Ack<T> => ({ ok: true, data });

  /** D-pad from the remote: YouTube, the program in front, or TVBox's own player. */
  const nav = (key: NavKey): Ack<unknown> => {
    // Android: its own keys (the remote's "home" still brings TVBox back, like for any program)
    if (!independent() && androidInFront() && !win?.isFocused()) {
      if (key === 'home') android.hide();
      else android.nav(key);
      return ok();
    }
    if (!independent() && apps.appInFront && !win?.isFocused()) {
      if (key === 'home') {
        void apps.focus('tvbox');
        return ok();
      }
      const map: Record<NavKey, string> = {
        up: 'up',
        down: 'down',
        left: 'left',
        right: 'right',
        enter: 'enter',
        back: 'escape',
        backspace: 'backspace',
        playpause: 'playpause',
        home: 'escape',
        search: 'f',
      };
      desktop.key(map[key], key === 'search' ? ['ctrl'] : []);
      return ok();
    }
    cursor.nudge();
    if (player.youtubeOpen) {
      youtube.nav(key);
      return ok();
    }
    const cmd: ControlCommand | null =
      key === 'enter' || key === 'playpause'
        ? { type: 'PLAY_PAUSE' }
        : key === 'left'
          ? { type: 'SEEK_RELATIVE', delta: -10 }
          : key === 'right'
            ? { type: 'SEEK_RELATIVE', delta: 10 }
            : key === 'up'
              ? { type: 'VOLUME_STEP', delta: 0.05 }
              : key === 'down'
                ? { type: 'VOLUME_STEP', delta: -0.05 }
                : key === 'back' || key === 'home'
                  ? { type: 'STOP' }
                  : null;
    if (cmd) void player.control(cmd);
    return ok();
  };
  conn.handle(Events.CONTROL, async (raw) => {
    const cmd = raw as unknown as ControlCommand;
    if (cmd.type === 'NAV') return nav(cmd.key);
    if (cmd.type === 'TEXT') {
      const text = String(cmd.text || '').slice(0, 2000);
      if (!independent() && androidInFront() && !win?.isFocused()) void android.text(text);
      else if (!independent() && apps.appInFront && !win?.isFocused()) desktop.text(text);
      else if (player.youtubeOpen) youtube.type(text);
      else return { ok: false, error: 'nothing_to_type_into' };
      return ok();
    }
    return player.control(cmd);
  });
  conn.handle(Events.CATALOG_GET, () => {
    const list = library.list();
    conn.emitEvent(Events.CATALOG, list);
    return ok(list);
  });
  conn.handle(Events.MEDIA_UPDATE, (p) => {
    const { mediaId, patch } = p as unknown as MediaUpdatePayload;
    return ok(library.update(mediaId, patch || {}));
  });
  conn.handle(Events.MEDIA_DELETE, async (p) => {
    const id = String(p.mediaId || '');
    if (player.state().mediaId === id) player.stop();
    await library.delete(id);
    return ok();
  });
  conn.handle(Events.TMDB_SEARCH, async (p) => {
    if (!tmdb.enabled) return { ok: false, error: 'no_tmdb_key' };
    return ok(await tmdb.search(String(p.query || ''), p.type === 'tv' ? 'tv' : 'movie'));
  });
  conn.handle(Events.MEDIA_APPLY_TMDB, async (p) => {
    const { mediaId, tmdbId, type, wholeShow } = p as unknown as MediaApplyTmdbPayload;
    await library.applyTmdb(mediaId, Number(tmdbId), type === 'tv' ? 'tv' : 'movie', !!wholeShow);
    return ok();
  });
  conn.handle(Events.LIBRARY_RESCAN, () => {
    void library.scan().then(() => library.retryTmdb());
    return ok();
  });
  conn.handle(Events.TORRENT_ADD, async (p) => {
    const { torrentBase64, torrentPath, play, link, meta } = p as unknown as TorrentAddPayload;
    let { magnet } = p as unknown as TorrentAddPayload;
    let buffer: Buffer | undefined;
    if (torrentBase64) buffer = Buffer.from(torrentBase64, 'base64');
    else if (torrentPath) buffer = await fs.promises.readFile(torrentPath);
    else if (link && !magnet) {
      try {
        const r = await indexer.resolveLink(String(link));
        magnet = r.magnet;
        buffer = r.buffer;
      } catch (e) {
        return { ok: false, error: (e as Error).message || 'download_failed' };
      }
    }
    if (!buffer && !(magnet && /^magnet:\?/i.test(magnet))) return { ok: false, error: 'bad_torrent' };
    const { id, existing } = await torrents.add({ magnet, buffer }, { autoplay: !!play });
    if (meta && typeof meta === 'object' && Number(meta.tmdbId)) {
      torrentMeta.set(id.toLowerCase(), {
        tmdbId: Number(meta.tmdbId),
        type: meta.type === 'tv' ? 'tv' : 'movie',
        title: String(meta.title || '').slice(0, 200),
        year: Number(meta.year) || undefined,
        poster: typeof meta.poster === 'string' ? meta.poster : undefined,
        backdrop: typeof meta.backdrop === 'string' ? meta.backdrop : undefined,
      });
      saveTorrentMeta();
    }
    toast(
      existing === 'done'
        ? play ? 'Уже скачано, включаем' : 'Эта раздача уже скачана'
        : play ? 'Торрент запущен — начнём показ, когда загрузится начало' : existing ? 'Эта раздача уже скачивается' : 'Торрент добавлен в загрузки',
      'info',
    );
    return ok({ id, existing });
  });
  conn.handle(Events.TORRENT_PREPARE, (p) => {
    const id = String(p.torrentId || '');
    if (!torrents.has(id) || typeof p.enable !== 'boolean') return { ok: false, error: 'bad_torrent' };
    torrents.preparation?.set(id, p.enable);
    return { ok: true };
  });
  conn.handle(Events.TORRENT_REMOVE, (p) => {
    const id = String(p.torrentId || '');
    const cur = player.currentTorrentFile();
    if (cur?.torrentId === id) player.stop();
    const playingId = player.state().mediaId;
    const playingItem = playingId ? library.get(playingId) : undefined;
    const removed = torrents.remove(id, !!p.deleteFiles);
    // its file was being watched from the library: stop before it disappears
    if (playingItem && removed.some((f) => path.resolve(f).toLowerCase() === path.resolve(playingItem.path).toLowerCase())) player.stop();
    if (torrentMeta.delete(id.toLowerCase())) saveTorrentMeta();
    if (removed.length) library.removePaths(removed);
    return ok();
  });
  conn.handle(Events.FS_LIST, async (p) => ok(await listDirectory(p.path ? String(p.path) : undefined, config.value.mediaDirs, p.purpose === 'apps' ? 'apps' : 'media')));
  const publishIdle = (idle: IdleSettings) => {
    conn.emitEvent(Events.IDLE, idle);
    send('tv:idle', idle);
  };
  /**
   * In the background: previews for the remote (files uploaded before previews existed) and
   * screen-sized copies of the pictures, so the screensaver never waits for a huge photo.
   */
  let preparing = false;
  let prepareAgain = false;
  const prepareIdleMedia = async (): Promise<void> => {
    if (preparing) {
      prepareAgain = true;
      return;
    }
    preparing = true;
    try {
      do {
        prepareAgain = false;
        const idle = getIdle();
        const thumbs = new Map<string, string>();
        for (const m of idle.screensaverMedia || []) {
          if (!m.src.startsWith('tvbox-file:') || m.thumb) continue;
          const t = await previews.thumbDataUrl(m.src.slice('tvbox-file:'.length)).catch(() => null);
          if (t) thumbs.set(m.id, t);
        }
        const wall = idle.wallpaper?.startsWith('tvbox-file:') && !idle.wallpaperThumb ? await previews.thumbDataUrl(idle.wallpaper.slice('tvbox-file:'.length)).catch(() => null) : null;
        if (thumbs.size || wall) {
          const cur = getIdle(); // the settings may have changed meanwhile
          const upd: IdleSettings = {
            ...cur,
            screensaverMedia: (cur.screensaverMedia || []).map((m) => (!m.thumb && thumbs.has(m.id) ? { ...m, thumb: thumbs.get(m.id) } : m)),
            ...(wall && cur.wallpaper === idle.wallpaper ? { wallpaperThumb: wall } : {}),
          };
          db.setJson('idle', upd);
          publishIdle(upd);
        }
        const { w, h } = screenPixels();
        for (const n of idleFiles(getIdle())) await previews.display(n, w, h).catch(() => null);
      } while (prepareAgain);
    } finally {
      preparing = false;
    }
  };
  conn.handle(Events.IDLE_GET, () => ok(getIdle()));
  conn.handle(Events.IDLE_UPDATE, (p) => {
    const { _meta, ...patch } = p as Record<string, unknown>;
    void _meta;
    const next: IdleSettings = { ...getIdle(), ...(patch as Partial<IdleSettings>) };
    db.setJson('idle', next);
    const files = idleFiles(next);
    uploads.prune(files);
    previews.prune(files);
    publishIdle(next);
    void prepareIdleMedia();
    return ok(next);
  });
  const settingsInfo = async (): Promise<TvSettings> => ({
    ...config.settings(),
    ...volume.settings(),
    youtubeSignedIn: await youtube.signedIn().catch(() => false),
    indexerStatus: await indexer.status(false),
    version: app.getVersion(),
    displays: describeDisplays(screen.getAllDisplays(), screen.getPrimaryDisplay().id),
    server: config.value.serverUrl === LOCAL_SERVER ? { mode: 'local', url: localServer?.publicUrl || '' } : { mode: 'cloud', url: config.value.serverUrl },
    lanDirectInfo: direct.running && direct.lan ? { port: direct.port, clients: direct.clients, urls: directUrls() } : null,
  });
  // the owner moves the TV between the internet server and "home network only": it shows a new QR
  conn.handle(Events.TV_SERVER_SET, (p) => {
    const raw = String(p.url || '').trim();
    const next = raw === LOCAL_SERVER ? LOCAL_SERVER : raw === 'cloud' ? DEFAULT_SERVER_URL : /^https?:\/\/[^\s]+$/.test(raw) ? raw.replace(/\/$/, '') : '';
    if (!next) return { ok: false, error: 'bad_url' };
    if (next === config.value.serverUrl) return ok();
    // answer first: the connection this request came by is about to close
    setTimeout(() => {
      config.update({ serverUrl: next, token: '' });
      direct.revoke();
      startConnection();
      void applyDirect();
    }, 400);
    return ok();
  });
  conn.handle(Events.TV_SETTINGS_GET, async () => {
    await volume.discover();
    return ok(await settingsInfo());
  });
  conn.handle(Events.TV_SETTINGS_UPDATE, async (p) => {
    const patch: Partial<TvSettings> = {};
    if (typeof p.tmdbApiKey === 'string') patch.tmdbApiKey = p.tmdbApiKey.trim();
    if (Array.isArray(p.mediaDirs)) patch.mediaDirs = (p.mediaDirs as unknown[]).map(String);
    if (typeof p.downloadDir === 'string' && p.downloadDir.trim()) patch.downloadDir = p.downloadDir.trim();
    if (typeof p.autostart === 'boolean') patch.autostart = p.autostart;
    if (typeof p.language === 'string') patch.language = p.language;
    if (p.trackersOff !== undefined) patch.trackersOff = BuiltinTrackers.known(p.trackersOff);
    if (p.indexer === null) patch.indexer = null;
    else if (p.indexer && typeof p.indexer === 'object') {
      const ix = p.indexer as Partial<IndexerSettings>;
      const url = String(ix.url || '').trim().replace(/\/$/, '');
      patch.indexer = url ? { kind: ix.kind === 'prowlarr' ? 'prowlarr' : 'jackett', url: /^https?:\/\//.test(url) ? url : `http://${url}`, apiKey: String(ix.apiKey || '').trim() } : null;
    }
    if (p.sponsorSkip === 'off' || p.sponsorSkip === 'button' || p.sponsorSkip === 'auto') patch.sponsorSkip = p.sponsorSkip as SponsorSkipMode;
    if (p.uiScale !== undefined) patch.uiScale = clampScale(p.uiScale);
    if (p.displayMode === 'appliance' || p.displayMode === 'screen' || p.displayMode === 'independent') patch.displayMode = p.displayMode as DisplayMode;
    if (typeof p.displayId === 'number' && isFinite(p.displayId)) patch.displayId = p.displayId;
    if (patch.displayMode === 'independent' && patch.displayId === undefined) {
      const chosen = pickPlacement(screen.getAllDisplays(), screen.getPrimaryDisplay().id, 'screen', config.value.displayId);
      patch.displayId = chosen.fullscreen ? chosen.display.id : undefined;
    }
    if (p.audioOutput === null) patch.audioOutput = null;
    else if (p.audioOutput !== undefined) {
      await volume.discover();
      const id = (p.audioOutput as { id?: unknown })?.id;
      const output = volume.settings().audioOutputs?.find(o => o.id === id);
      if (!output) return { ok: false, error: 'audio_unavailable' };
      patch.audioOutput = output;
    }
    if (typeof p.lanDirect === 'boolean') patch.lanDirect = p.lanDirect;
    const before = config.settings();
    config.update(patch);
    if (patch.sponsorSkip) youtube.setSponsorMode(patch.sponsorSkip);
    if (patch.uiScale !== undefined) send('tv:ui', ui());
    if (patch.displayMode !== undefined || 'displayId' in patch) placeWindow();
    if ('audioOutput' in patch || patch.displayMode !== undefined || 'displayId' in patch) {
      volume.apply();
      await volume.discover();
      await volume.refresh();
      player.emit('state', player.state());
    }
    tmdb.configure(config.value.tmdbApiKey, config.value.language);
    if (patch.autostart !== undefined) applyAutostart();
    if (patch.lanDirect !== undefined) setTimeout(() => void applyDirect(), 500);
    if (patch.mediaDirs || patch.downloadDir) void library.scan();
    if ((patch.tmdbApiKey !== undefined && patch.tmdbApiKey !== before.tmdbApiKey) || (patch.language && patch.language !== before.language)) {
      library.retryTmdb();
    }
    return ok(await settingsInfo());
  });
  conn.handle(Events.POWER, (p) => {
    const action = String(p.action) as PowerAction;
    setTimeout(() => {
      if (action === 'restart-app') {
        app.relaunch();
        app.exit(0);
      } else if (['sleep', 'shutdown', 'reboot'].includes(action)) {
        player.stop();
        void platform.power(action as Exclude<PowerAction, 'restart-app'>).catch((e) => console.error('[tv] power', e));
      }
    }, 400);
    return ok();
  });
  conn.handle(Events.TV_UPDATE, async () => {
    const r = await updater.install();
    if (r.ok) toast('Устанавливаем обновление — TVBox перезапустится', 'info');
    return r;
  });
  conn.handle(Events.YOUTUBE_LOGIN, async () => {
    if (await youtube.signedIn()) return ok({ signedIn: true });
    if (!player.youtubeOpen) player.stop();
    await youtube.login();
    return ok();
  });
  conn.handle(Events.YOUTUBE_OPEN, async (p) => {
    const videoId = typeof p.videoId === 'string' ? p.videoId : undefined;
    const search = typeof p.search === 'string' ? p.search : undefined;
    return player.openYoutube({ videoId, search });
  });
  conn.handle(Events.YOUTUBE_LOGOUT, async () => {
    await youtube.logout();
    return ok(await settingsInfo());
  });
  youtube.on('signed-in', () => toast('YouTube: аккаунт подключён — рекомендации, подписки и история теперь ваши', 'success'));

  // ---- app launcher
  const fail0 = (e: unknown): Ack<never> => ({ ok: false, error: (e as Error).message || 'error' });
  /** Android apps sit on the same shelf as the PC's programs */
  const androidEntries = async (includeHidden: boolean): Promise<AppEntry[]> => {
    if (!android.installed) return [];
    const hidden = new Set(db.getJson<string[]>('android:hidden') || []);
    const list = await android.apps().catch(() => [] as AndroidApp[]);
    return list
      .map((a): AppEntry => ({ id: `android:${a.pkg}`, name: a.name, kind: 'android', target: a.pkg, icon: a.icon || a.banner, fullscreen: true, hidden: hidden.has(a.pkg) || undefined }))
      .filter((a) => includeHidden || !a.hidden);
  };
  conn.handle(Events.APPS_LIST, async (p) => {
    const [pc, droid] = await Promise.all([apps.available ? apps.list({ refresh: !!p.refresh, includeHidden: !!p.includeHidden }) : Promise.resolve([] as AppEntry[]), androidEntries(!!p.includeHidden)]);
    if (!apps.available && !droid.length) return { ok: false, error: 'not_supported' };
    return ok([...droid, ...pc]);
  });
  conn.handle(Events.APPS_LAUNCH, (p) => {
    const id = String(p.id || '');
    if (id.startsWith('android:')) return android.open({ pkg: id.slice(8) });
    return apps.launch(id);
  });
  conn.handle(Events.ANDROID_PLAY_INSTALL, async (p) => {
    const pkg = typeof p.pkg === 'string' ? p.pkg : extractPlayPackage(String(p.url || ''));
    if (!pkg) return { ok: false, error: 'bad_package' };
    if (!android.installed) return { ok: false, error: 'android_not_installed' };
    // takes a while (download + install): answer now, tell everyone when it is done
    void android.playInstall(pkg).then((r) => {
      if (r.ok) toast(r.already ? 'Приложение уже установлено — открыто на ТВ' : 'Приложение установлено — оно в «Играх и приложениях»', 'info');
      else toast(`Не удалось установить: ${r.error}`, 'warning');
    });
    return ok();
  });
  conn.handle(Events.APPS_CLOSE, (p) =>
    apps.close({ hwnd: p.hwnd ? String(p.hwnd) : undefined, appId: p.appId ? String(p.appId) : undefined, force: !!p.force }),
  );
  conn.handle(Events.APPS_FOCUS, (p) => apps.focus(p.tvbox ? 'tvbox' : String(p.hwnd || '')));
  conn.handle(Events.APPS_WINDOW, (p) => apps.windowAction(String(p.hwnd || ''), String(p.action || '')));
  conn.handle(Events.APPS_ADD, async (p) => {
    try {
      return ok(await apps.addCustom(String(p.path || ''), typeof p.name === 'string' ? p.name : undefined));
    } catch (e) {
      return fail0(e);
    }
  });
  const hideAndroidApp = (pkg: string, hidden: boolean) => {
    const set = new Set(db.getJson<string[]>('android:hidden') || []);
    if (hidden) set.add(pkg);
    else set.delete(pkg);
    db.setJson('android:hidden', [...set]);
  };
  conn.handle(Events.APPS_UPDATE, async (p) => {
    const id = String(p.id || '');
    if (id.startsWith('android:')) {
      const patch = (p.patch || {}) as { hidden?: boolean };
      if (typeof patch.hidden === 'boolean') hideAndroidApp(id.slice(8), patch.hidden);
      return ok((await androidEntries(true)).find((a) => a.id === id));
    }
    const r = apps.update(id, (p.patch || {}) as Record<string, unknown>);
    return r ? ok(r) : { ok: false, error: 'not_found' };
  });
  conn.handle(Events.APPS_REMOVE, (p) => {
    const id = String(p.id || '');
    if (id.startsWith('android:')) {
      hideAndroidApp(id.slice(8), true);
      return ok();
    }
    apps.remove(id);
    return ok();
  });
  // touchpad & keyboard from the remote (no acks, high frequency)
  let inputWarnedAt = 0;
  const mouseScale = () => {
    const d = tvDisplay();
    return Math.max(1, (d.size.width * d.scaleFactor) / 1280);
  };
  conn.handle(Events.INPUT, (p) => {
    const events = Array.isArray(p.events) ? (p.events as InputEvent[]).slice(0, 200) : [];
    if (!desktop.available) return ok();
    // the helper is broken (policy, antivirus…): say so instead of silently ignoring the touchpad
    if (desktop.failure && Date.now() - inputWarnedAt > 60000) {
      inputWarnedAt = Date.now();
      toast(`Тачпад не работает: ${desktop.failure}`, 'error');
    }
    let dx = 0;
    let dy = 0;
    const flushMove = () => {
      if (dx || dy) desktop.move(dx * mouseScale(), dy * mouseScale());
      dx = 0;
      dy = 0;
    };
    for (const e of events) {
      if (!e || typeof e !== 'object') continue;
      if (e.t === 'move') {
        dx += Number(e.dx) || 0;
        dy += Number(e.dy) || 0;
        continue;
      }
      flushMove();
      if (e.t === 'click') desktop.click(e.b || 'left', !!e.double);
      else if (e.t === 'down') desktop.button(e.b || 'left', true);
      else if (e.t === 'up') desktop.button(e.b || 'left', false);
      else if (e.t === 'scroll') desktop.wheel(Number(e.dy) || 0, Number(e.dx) || 0);
      else if (e.t === 'key') desktop.key(String(e.key || ''), Array.isArray(e.mods) ? e.mods : []);
      else if (e.t === 'text') desktop.text(String(e.text || ''));
    }
    flushMove();
    return ok();
  });

  // ---- catalog & torrent search
  conn.handle(Events.CATALOG_HOME, async () => {
    try {
      const [home, ix] = await Promise.all([catalog.home(), indexer.status(false)]);
      return ok({ ...home, indexer: ix });
    } catch (e) {
      return fail0(e);
    }
  });
  conn.handle(Events.CATALOG_BROWSE, async (p) => {
    try {
      return ok(await catalog.browse(p as never));
    } catch (e) {
      return fail0(e);
    }
  });
  conn.handle(Events.CATALOG_DETAILS, async (p) => {
    try {
      return ok(await catalog.details(Number(p.id), p.type === 'tv' ? 'tv' : 'movie'));
    } catch (e) {
      return fail0(e);
    }
  });
  conn.handle(Events.TORRENT_SEARCH, async (p) => {
    try {
      if (p.tmdbId) {
        const type = p.type === 'tv' ? 'tv' : 'movie';
        const t = await catalog.searchTitles(Number(p.tmdbId), type);
        const season = p.season !== undefined && p.season !== null ? Number(p.season) : undefined;
        return ok(await indexer.search({ titles: t.titles, year: t.year, type, season }));
      }
      return ok(await indexer.search({ query: String(p.query || ''), type: p.type === 'tv' ? 'tv' : 'movie' }));
    } catch (e) {
      return fail0(e);
    }
  });
  conn.handle(Events.INDEXER_TEST, async (p) => {
    const s = p.url ? { kind: p.kind === 'prowlarr' ? 'prowlarr' : 'jackett', url: String(p.url).replace(/\/$/, ''), apiKey: String(p.apiKey || '') } as IndexerSettings : null;
    if (!s) return ok(await indexer.status(true));
    try {
      return ok({ mode: 'configured', kind: s.kind, url: s.url, trackers: await indexer.test(s) });
    } catch (e) {
      return fail0(e);
    }
  });

  // ---- music
  const metaUser = (p: Record<string, unknown>) => {
    const m = p._meta as { user?: { name?: string; email?: string } } | undefined;
    return m?.user?.name || m?.user?.email;
  };
  const fail = (e: unknown): Ack<never> => ({ ok: false, error: (e as Error).message || 'error' });
  conn.handle(Events.MUSIC_SOURCES, () => ok(music.list()));
  conn.handle(Events.MUSIC_SOURCE_ADD, async (p) => {
    try {
      const src = await music.add(p as unknown as MusicSourceAddPayload, metaUser(p));
      conn.emitEvent(Events.MUSIC_SOURCES_CHANGED, music.list());
      return ok(src);
    } catch (e) {
      return fail(e);
    }
  });
  conn.handle(Events.MUSIC_SOURCE_REMOVE, (p) => {
    music.remove(String(p.sourceId || p.id || ''));
    conn.emitEvent(Events.MUSIC_SOURCES_CHANGED, music.list());
    return ok(music.list());
  });
  conn.handle(Events.MUSIC_BROWSE, async (p) => {
    try {
      return ok(await music.browse(String(p.sourceId), String(p.view) as MusicView, Number(p.offset) || 0, Number(p.limit) || 60));
    } catch (e) {
      return fail(e);
    }
  });
  conn.handle(Events.MUSIC_ITEM, async (p) => {
    try {
      const type = p.type === 'artist' || p.type === 'playlist' ? p.type : 'album';
      return ok(await music.item(String(p.sourceId), type, String(p.id)));
    } catch (e) {
      return fail(e);
    }
  });
  conn.handle(Events.MUSIC_SEARCH, async (p) => {
    try {
      return ok(await music.search(String(p.query || ''), p.sourceId ? String(p.sourceId) : undefined));
    } catch (e) {
      return fail(e);
    }
  });
  conn.handle(Events.MUSIC_COVER, async (p) => {
    const url = await music.coverDataUrl(String(p.sourceId || ''), String(p.id || ''));
    return url ? ok(url) : { ok: false, error: 'no_cover' };
  });
  conn.handle(Events.MUSIC_CACHE, (p) => {
    if (p.clear) music.clearCache();
    if (typeof p.limitBytes === 'number') music.setCacheLimit(p.limitBytes);
    return ok(music.cacheInfo());
  });

  // ---- TV channels
  conn.handle(Events.IPTV_BROWSE, async (p) => {
    try {
      return ok(await iptv.browse(p as never, config.value.language));
    } catch (e) {
      return fail0(e);
    }
  });
  conn.handle(Events.IPTV_PLAYLIST_ADD, async (p) => {
    try {
      return ok(await iptv.addPlaylist(String(p.url || ''), typeof p.name === 'string' ? p.name : undefined));
    } catch (e) {
      return fail0(e);
    }
  });
  conn.handle(Events.IPTV_PLAYLIST_REMOVE, (p) => {
    iptv.removePlaylist(String(p.id || ''));
    return ok();
  });

  // ---- system monitor (owner)
  conn.handle(Events.SYSTEM_STATS, async () => {
    // TVBox's own helper processes (renderers, GPU) are never offered for closing
    monitor.addOwnPids(app.getAppMetrics().map((m) => m.pid));
    return ok(await monitor.stats());
  });
  conn.handle(Events.SYSTEM_KILL, (p) => {
    const r = monitor.kill(Number(p.pid), typeof p.name === 'string' ? p.name : undefined);
    if (r.ok) console.log(`[tv] closed process ${p.pid} (${p.name || '?'}) from the remote`);
    return r;
  });

  // ---- uploads (screensaver media)
  conn.handle(Events.UPLOAD_BEGIN, (p) => {
    try {
      return ok(uploads.begin(String(p.name || ''), Number(p.size) || 0));
    } catch (e) {
      return fail(e);
    }
  });
  conn.handle(Events.UPLOAD_CHUNK, (p) => {
    try {
      return ok({ received: uploads.chunk(String(p.uploadId), Number(p.index), p.data) });
    } catch (e) {
      return fail(e);
    }
  });
  conn.handle(Events.UPLOAD_END, async (p) => {
    try {
      const f = uploads.end(String(p.uploadId));
      // a small preview right away, so the remote shows what was uploaded
      const thumb = (await previews.thumbDataUrl(f.name).catch(() => null)) || undefined;
      return ok({ src: `tvbox-file:${f.name}`, name: f.name, thumb });
    } catch (e) {
      return fail(e);
    }
  });

  for (const evt of WEBRTC_EVENTS) {
    conn.handle(evt, (msg) => {
      send('tv:signal', { event: evt, msg });
      return ok();
    });
  }

  // ------------------------------------------------------------------ renderer IPC
  ipcMain.handle('tv:move', (e, move) => {
    if (e.sender === win?.webContents) conn.moveScreen(move === true);
  });
  ipcMain.on('tv:outputs-changed', e => {
    if (e.sender === win?.webContents) void volume.discover();
  });
  ipcMain.handle('tv:status', () => conn.status());
  ipcMain.on('tv:launch-cancel', () => {
    covering = false;
    win?.setAlwaysOnTop(false);
    send('tv:launching', null);
  });
  ipcMain.handle('tv:catalog', () => library.list());
  ipcMain.handle('tv:idle', () => getIdle());
  ipcMain.handle('tv:ice', () => conn.iceServers());
  ipcMain.handle('tv:ui', () => ui());
  ipcMain.on('tv:window', (_e, a: string) => {
    if (!win || win.isDestroyed() || win.isFullScreen()) return;
    if (a === 'minimize') win.minimize();
    else if (a === 'maximize') (win.isMaximized() ? win.unmaximize() : win.maximize());
    else if (a === 'close') app.quit();
  });
  ipcMain.handle('tv:setServer', (_e, url: string) => {
    const u = String(url || '').trim();
    if (u) {
      const next = u === LOCAL_SERVER ? LOCAL_SERVER : u === 'cloud' ? DEFAULT_SERVER_URL : /^https?:\/\//.test(u) ? u : `https://${u}`;
      if (next !== config.value.serverUrl) {
        config.update({ serverUrl: next, token: '' });
        direct.revoke();
        void applyDirect();
        startConnection();
      }
    }
    return conn.status();
  });
  ipcMain.on('tv:report', (_e, r: RendererReport) => player.onReport(r));
  ipcMain.on('tv:cast', (_e, s: CastState) => player.onCastState(s));
  ipcMain.on('tv:signal', (_e, p: { event: string; msg: SignalMessage }) => conn.emitEvent(p.event, p.msg));
  ipcMain.on('tv:key', (_e, key: string) => {
    // YouTube is on screen but the keyboard focus stayed on the TVBox page: pass the key on
    if (player.youtubeOpen) {
      const nk = navKeyFromKeyboard(key);
      if (nk) youtube.nav(nk);
      return;
    }
    const map: Record<string, ControlCommand> = {
      ' ': { type: 'PLAY_PAUSE' },
      MediaPlayPause: { type: 'PLAY_PAUSE' },
      Enter: { type: 'PLAY_PAUSE' },
      ArrowLeft: { type: 'SEEK_RELATIVE', delta: -10 },
      ArrowRight: { type: 'SEEK_RELATIVE', delta: 10 },
      MediaTrackPrevious: { type: 'PREVIOUS' },
      MediaTrackNext: { type: 'NEXT' },
      ArrowUp: { type: 'VOLUME_STEP', delta: 0.05 },
      ArrowDown: { type: 'VOLUME_STEP', delta: -0.05 },
      AudioVolumeMute: { type: 'MUTE' },
      m: { type: 'MUTE' },
      Escape: { type: 'STOP' },
      MediaStop: { type: 'STOP' },
      BrowserBack: { type: 'STOP' },
      f: { type: 'FULLSCREEN' },
      F11: { type: 'FULLSCREEN' },
    };
    const cmd = map[key];
    if (cmd) void player.control(cmd);
  });

  // ------------------------------------------------------------------ window
  /** Move the window to its screen (mode changed, the TV was plugged in or out). */
  let fullscreenTimer: NodeJS.Timeout | undefined;
  let hiddenForDisplay = false;
  const placeWindow = () => {
    if (!win || win.isDestroyed()) return;
    clearTimeout(fullscreenTimer);
    if (topmostTimer) clearTimeout(topmostTimer);
    const { display, fullscreen } = placement();
    if (independent() && fullscreen && config.value.displayId == null) config.update({ displayId: display.id });
    wasFullscreen = fullscreen;
    send('tv:ui', ui());
    volume.apply();
    if (waiting()) {
      hiddenForDisplay = true;
      win.hide();
      if (player.isPlaying) void player.control({ type: 'PAUSE' });
      return;
    }
    const restore = hiddenForDisplay;
    hiddenForDisplay = false;
    const target = fullscreen ? display.bounds : windowBounds(display);
    const b = win.getBounds();
    const here = b.x === target.x && b.y === target.y && b.width === target.width && b.height === target.height;
    if (independent()) {
      if (restore || win.isVisible()) showIndependent(win, target);
      return;
    }
    win.setFocusable(true);
    win.setAlwaysOnTop(false);
    if (restore) win.showInactive();
    if (here && win.isFullScreen() === fullscreen) return;
    if (win.isFullScreen()) win.setFullScreen(false);
    win.setBounds(target);
    if (fullscreen) fullscreenTimer = setTimeout(() => win && !win.isDestroyed() && !independent() && win.setFullScreen(true), 150);
  };
  let displayTimer: NodeJS.Timeout | undefined;
  const displaysChanged = () => {
    if (independent()) placeWindow();
    clearTimeout(displayTimer);
    displayTimer = setTimeout(() => { placeWindow(); void volume.discover(); }, 750);
  };
  keepAboveTaskbar(() => win, () => independent() && !waiting());
  screen.on('display-added', displaysChanged);
  screen.on('display-removed', displaysChanged);
  screen.on('display-metrics-changed', displaysChanged);

  const createWindow = () => {
    const { display, fullscreen } = placement();
    const bounds = fullscreen ? display.bounds : windowBounds(display);
    win = new BrowserWindow({
      icon: path.join(__dirname, '..', 'build', 'icon.png'),
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      fullscreen: fullscreen && !independent(),
      focusable: !independent(),
      frame: false,
      autoHideMenuBar: true,
      backgroundColor: '#05060a',
      title: 'TVBox',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    volume.attach(win.webContents);
    win.once('ready-to-show', () => {
      if (!independent()) return win?.show();
      hiddenForDisplay = true;
      placeWindow();
    });
    win.on('closed', () => (win = null));
    // keep the TV window on top of everything else
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'q') {
        e.preventDefault();
        app.quit();
      }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const dev = process.env.VITE_DEV_SERVER_URL;
    void win.loadURL(dev || `${server.base}/`);
  };
  createWindow();

  if (process.platform === 'win32') {
    const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png'));
    tray = new Tray(icon.resize({ width: 32, height: 32 }));
    tray.setToolTip('TVBox');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Показать TVBox', click: () => {
        if (waiting()) tray?.displayBalloon({ title: 'TVBox', content: 'Подключите выбранный экран или смените его на пульте.' });
        else showTvbox();
      } },
      { type: 'separator' },
      { label: 'Выйти из TVBox', click: () => app.quit() },
    ]));
    tray.on('click', () => tray?.popUpContextMenu());
  }

  app.on('second-instance', () => {
    if (!win) createWindow();
    else if (independent()) showTvbox();
    else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  // ------------------------------------------------------------------ start
  startConnection();
  apps.start();
  cursor.start();
  torrents.restore();
  void library.scan();
  setTimeout(() => void prepareIdleMedia(), 15_000);
  // channels: own playlists and the open list are ready before anyone opens the page
  setTimeout(() => {
    void iptv.loadPlaylists();
    void iptv.ensureOpen();
  }, 30_000);
  void volume.refresh().then(() => player.emit('state', player.state()));
  setInterval(() => {
    if (independent() && !waiting()) {
      void volume.discover();
      void volume.verify();
    }
    const before = { ...volume.state };
    void volume.refresh().then((v) => {
      if (v.volume !== before.volume || v.muted !== before.muted) conn.emitEvent(Events.PLAYER_STATE, player.state());
    });
  }, 4000);
  setInterval(() => void library.scan(), 15 * 60 * 1000);
  // the disk is full / memory is gone: the owner hears it on the phone, not when things break
  setInterval(() => {
    void monitor.quickCheck().then((list) => {
      for (const w of list) conn.emitEvent(Events.TOAST, { message: `${w.text} · Ещё → Телевизор → Состояние компьютера`, kind: 'warning' });
    });
  }, 5 * 60 * 1000);
  // Updates install by themselves as soon as the TV is idle: the TV client must keep up with the
  // server and the remotes (a stale TV ignores new commands from an updated remote).
  const tryAutoUpdate = async () => {
    if (!updater.available || !app.isPackaged) return;
    const busy = player.isPlaying || player.youtubeOpen || apps.appInFront || !!apps.getState().launching;
    if (busy) return;
    console.log(`[tv] auto-update to ${updater.latest?.version}`);
    toast(`Устанавливаем обновление TVBox ${updater.latest?.version} — вернёмся через минуту`, 'info');
    const r = await updater.install();
    if (!r.ok) console.error('[tv] auto-update failed', r.error);
  };
  updater.on('available', () => setTimeout(() => void tryAutoUpdate(), 15_000));
  setTimeout(() => void updater.check(), 20_000);
  setInterval(() => void updater.check(), 30 * 60 * 1000);
  setInterval(() => void tryAutoUpdate(), 2 * 60 * 1000);

  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    tray?.destroy();
    tray = null;
    e.preventDefault();
    player.stop();
    conn.stop();
    android.dispose();
    void localServer?.close();
    void direct.stop();
    home.stop();
    cursor.stop();
    monitor.dispose();
    iptv.dispose();
    apps.dispose();
    platform.volume.dispose();
    outputVolume?.dispose();
    server.close();
    db.close();
    void torrents.destroy().finally(() => app.exit(0));
  });
  app.on('window-all-closed', () => app.quit());
}
