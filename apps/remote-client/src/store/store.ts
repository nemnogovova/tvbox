import { haptic } from '../lib/haptics';
import { create } from 'zustand';
import { io, type Socket } from 'socket.io-client';
import {
  EMPTY_PLAYER_STATE,
  Events,
  PROTOCOL_VERSION,
  type Ack,
  type AdminState,
  type AppsState,
  type AuthResult,
  type InputEvent,
  type ControlCommand,
  type IdleSettings,
  type LinkStartResult,
  type MediaItem,
  type MusicSource,
  type PlayerState,
  type PresenceInfo,
  type SyncPayload,
  type TorrentInfo,
  type User,
  type YoutubeState,
  type PartyState,
  type AndroidState,
  type DirectInfo,
  TV_REQUEST_EVENTS,
} from '@tvbox/shared';
import { getPref, setPref, getServerUrl, getToken, setServerUrl, setToken } from '../lib/config';
import { isNative, startBackgroundControl, stopBackgroundControl } from '../lib/native';

export type ToastKind = 'info' | 'success' | 'error' | 'warning';
export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  /** fading out */
  leaving?: boolean;
}

type ConnStatus = 'connecting' | 'online' | 'offline';
type AuthState = 'unknown' | 'anon' | 'authed';

interface Optimistic {
  status?: PlayerState['status'];
  position?: number;
  volume?: number;
  muted?: boolean;
  until: number;
}

export interface StoreState {
  serverUrl: string;
  conn: ConnStatus;
  /** 'direct': commands go straight to the TV over the home Wi-Fi (local-first) */
  link: 'server' | 'direct' | 'loopback';
  auth: AuthState;
  user: User | null;
  authError: string | null;
  deniedEmail: string | null;

  presence: PresenceInfo;
  player: PlayerState;
  playerReceivedAt: number;
  optimistic: Optimistic | null;
  catalog: MediaItem[];
  torrents: TorrentInfo[];
  idle: IdleSettings | null;
  admin: AdminState | null;
  toasts: Toast[];
  kickedReason: string | null;
  /** Music services connected to the TV (null = not loaded yet) */
  musicSources: MusicSource[] | null;
  /** Programs open on the TV PC (app launcher) */
  apps: AppsState | null;
  /** YouTube TV on the TV */
  youtube: YoutubeState | null;
  /** Android on the TV PC (null: unknown / TV older than 3.3.2) */
  android: AndroidState | null;
  /** Guest jukebox of the home (null — off) */
  party: PartyState | null;
  /** Protocol version of the server (null = unknown yet). Older than ours → features are missing. */
  serverProtocol: number | null;
}

const initial: StoreState = {
  serverUrl: getServerUrl(),
  conn: 'connecting',
  link: 'server',
  auth: getToken() ? 'unknown' : 'anon',
  user: null,
  authError: null,
  deniedEmail: null,
  presence: { tvConnected: false, remotes: [] },
  player: { ...EMPTY_PLAYER_STATE },
  playerReceivedAt: Date.now(),
  optimistic: null,
  catalog: [],
  torrents: [],
  idle: null,
  admin: null,
  toasts: [],
  kickedReason: null,
  musicSources: null,
  apps: null,
  youtube: null,
  android: null,
  party: null,
  serverProtocol: null,
};

export const useStore = create<StoreState>(() => initial);
const set = useStore.setState;
const get = useStore.getState;

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

let toastSeq = 1;
export function toast(message: string, kind: ToastKind = 'info', ms = 3500): void {
  const id = toastSeq++;
  // felt without looking: an error buzzes twice
  if (kind === 'error') haptic('double');
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, message }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t)) })), ms);
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms + 260);
}

const ERROR_TEXT: Record<string, string> = {
  audio_unavailable: 'Выход отключён. Обновите список устройств.',
  tv_offline: 'Телевизор не в сети',
  tv_timeout: 'Телевизор не ответил',
  forbidden: 'Недостаточно прав',
  dictator_mode: 'Владелец временно заблокировал управление',
  unauthorized: 'Нужно войти',
  not_found: 'Не найдено',
  offline: 'Нет связи с сервером',
  expired: 'Код устарел — попросите новый',
  not_member: 'Этот ТВ в другом доме. На экране ТВ выберите «Перенести в другой дом» и введите новый код.',
  owner_only: 'Подключить телевизор можно только в свой дом',
  no_home: 'Сначала подключите телевизор или войдите в дом по приглашению',
  invite_invalid: 'Приглашение недействительно — попросите новую ссылку',
  last_owner: 'Вы единственный владелец — передайте дом кому-то или удалите его',
  self: 'С собой так нельзя',
  bad_name: 'Укажите название',
  device_gone: 'Устройство уже отключилось',
  invalid_email: 'Некорректный email',
  invalid_credentials: 'Неверный логин или пароль',
  pending_approval: 'Аккаунт ждёт одобрения администратора сервера',
  username_taken: 'Такой логин уже занят',
  weak_password: 'Пароль слишком короткий — минимум 4 символа',
  bad_username: 'Логин: 3–32 символа, буквы, цифры, точка, дефис или _',
  registration_closed: 'Регистрация закрыта — нужна ссылка-приглашение',
  too_many_attempts: 'Слишком много попыток — подождите пару минут',
  wrong_password: 'Текущий пароль указан неверно',
  google_in_use: 'Этот Google-аккаунт уже привязан к другому пользователю',
  need_password: 'Сначала задайте логин и пароль — иначе вы не сможете войти',
  not_allowed: 'Этому аккаунту вход не разрешён',
  auth_failed: 'Сервер отклонил логин или пароль',
  unreachable: 'Телевизор не может достучаться до сервера — проверьте адрес',
  timeout: 'Сервер не ответил вовремя',
  not_subsonic: 'По этому адресу нет Subsonic / Navidrome',
  source_not_found: 'Источник удалён',
  queue_empty: 'Дальше ничего нет',
  no_update: 'Обновлений нет',
  not_supported: 'Обновление доступно только для установленной версии под Windows',
  unsupported_type: 'Такой формат файла не поддерживается',
  too_large: 'Файл слишком большой',
  bad_youtube_link: 'Не похоже на ссылку YouTube',
  bad_twitch_link: 'Не похоже на канал Twitch',
  twitch_not_configured: 'Twitch на сервере не подключён',
  twitch_bad_keys: 'Twitch не принял эти ключи — проверьте Client ID и Client Secret',
  twitch_unavailable: 'Twitch сейчас не отвечает',
  youtube_playlist_unavailable: 'Плейлист не найден: он закрытый или удалён',
  server_outdated: 'Сервер TVBox устарел — на ПК запустите deploy.ps1',
  tv_outdated: 'На телевизоре старая версия TVBox — обновите её в настройках',
  no_tmdb_key: 'Для каталога нужен ключ TMDb — добавьте его в настройках ТВ',
  tmdb_unauthorized: 'TMDb отклонил ключ — проверьте его в настройках',
  no_indexer: 'Поиск раздач не настроен: установите Jackett или Prowlarr на ПК с TVBox',
  not_a_torrent: 'Индексатор вернул не торрент-файл',
  download_failed: 'Не удалось скачать торрент у индексатора',
  launch_failed: 'Программа не запустилась',
  window_fixed_size: 'У этого окна фиксированный размер — растянуть нельзя',
  nothing_to_type_into: 'Некуда вводить: откройте YouTube или программу',
  torrent_not_ready: 'Торрент ещё готовится',
  nothing_to_skip: 'Реклама в ролике уже закончилась',
  party_closed: 'Джукбокс выключен — попросите хозяина включить его снова',
  youtube_only: 'Подходят только ссылки на YouTube',
  playlist_not_allowed: 'Целый плейлист нельзя — добавьте одно видео',
  queue_full: 'Очередь заполнена — подождите, пока что-нибудь доиграет',
  guest_limit: 'У вас уже 5 песен в очереди — подождите, пока они сыграют',
  too_fast: 'Не так быстро — подождите пару секунд',
  bad_track: 'Эту песню добавить не получилось',
  search_failed: 'Поиск не удался',
  protected_process: 'Это часть Windows или сам TVBox — закрывать нельзя',
  process_gone: 'Программа уже закрылась',
  process_denied: 'Windows не дала закрыть программу — нужны права администратора',
  kill_failed: 'Не удалось закрыть программу',
  bad_url: 'Нужна ссылка, которая начинается с http:// или https://',
  not_a_playlist: 'По этой ссылке не M3U-плейлист',
  playlist_unreachable: 'Плейлист не открылся — проверьте ссылку',
  channel_not_found: 'Канал больше недоступен — обновите список',
};
export const errorText = (code?: string) => (code && ERROR_TEXT[code]) || code || 'Ошибка';

// ---------------------------------------------------------------------------
// Socket
// ---------------------------------------------------------------------------

let socket: Socket | null = null;
let linkWaiter: ((token: string) => void) | null = null;

export function getSocket(): Socket | null {
  return socket;
}

export function request<T = unknown>(event: string, data?: unknown, timeoutMs = 25000): Promise<Ack<T>> {
  return new Promise((resolve) => {
    const d = directLink();
    if (d && DIRECT_EVENTS.has(event)) {
      d.timeout(timeoutMs).emit(event, data ?? {}, (err: Error | null, res: Ack<T>) => {
        if (err) resolve({ ok: false, error: 'tv_timeout' });
        else resolve(res && typeof res === 'object' ? res : { ok: true });
      });
      return;
    }
    const s = socket;
    if (!s) return resolve({ ok: false, error: 'offline' });
    const send = () =>
      s.timeout(timeoutMs).emit(event, data ?? {}, (err: Error | null, res: Ack<T>) => {
        if (err) resolve({ ok: false, error: 'tv_timeout' });
        else resolve(res && typeof res === 'object' ? res : { ok: true });
      });
    if (s.connected) return send();
    // the phone just woke up and the socket is reconnecting: a press right then is not lost
    if (s.active) {
      const t = setTimeout(() => {
        s.off('connect', go);
        resolve({ ok: false, error: 'offline' });
      }, 4000);
      const go = () => {
        clearTimeout(t);
        // the server needs a moment to authenticate the fresh connection
        setTimeout(send, 300);
      };
      s.once('connect', go);
      return;
    }
    resolve({ ok: false, error: 'offline' });
  });
}

/** request() that shows an error toast on failure */
export async function act<T = unknown>(event: string, data?: unknown, okMessage?: string): Promise<Ack<T>> {
  const res = await request<T>(event, data);
  if (!res.ok) toast(errorText(res.error), 'error');
  else if (okMessage) toast(okMessage, 'success');
  return res;
}

function loadMusicSources(): void {
  set({ musicSources: null });
  if (get().user?.homeId === null) return set({ musicSources: [] });
  void request<MusicSource[]>(Events.MUSIC_SOURCES).then((r) => set({ musicSources: r.ok ? r.data || [] : [] }));
}

// ---------------------------------------------------------------------------
// Homes (one TV and its people)
// ---------------------------------------------------------------------------

/** Invitation from a /join/<code> link, used when signing in / registering from it. */
let pendingInvite: string | null = null;
export function setPendingInvite(code: string | null): void {
  pendingInvite = code ? code.trim().toUpperCase() : null;
}

export async function switchHome(homeId: string): Promise<boolean> {
  const r = await request(Events.HOME_SWITCH, { homeId });
  if (!r.ok) toast(errorText(r.error), 'error');
  return r.ok;
}

export async function joinHome(code: string): Promise<{ ok: boolean; name?: string }> {
  const r = await request<{ homeId: string; name: string }>(Events.HOME_JOIN, { code: code.trim().toUpperCase() });
  if (!r.ok) {
    toast(errorText(r.error), 'error');
    return { ok: false };
  }
  return { ok: true, name: r.data?.name };
}

function authenticate(): void {
  const token = getToken();
  if (!socket || !token) {
    set({ auth: 'anon' });
    return;
  }
  socket.emit(Events.AUTH, { token, tvId: getPref('selectedTv', '') || undefined }, (res: AuthResult) => {
    if (res?.ok && res.user) {
      set({ auth: 'authed', user: res.user, authError: null, deniedEmail: null, kickedReason: null });
      pendingInvite = null;
      loadMusicSources();
      void setupDirect();
      if (getPref('bgControl', true)) void startBackgroundControl(get().serverUrl, token, get().presence.tvId);
    } else {
      if (res?.error && res.error !== 'missing_credentials') setToken(null);
      set({ auth: 'anon', user: null, authError: res?.error === 'not_allowed' || res?.error === 'pending_approval' ? res.error : null });
    }
  });
}

export function connect(): void {
  socket?.removeAllListeners();
  socket?.disconnect();
  const url = get().serverUrl;
  const s = io(url, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 4000,
    timeout: 10000,
  });
  socket = s;
  set({ conn: 'connecting' });

  s.on('connect', () => {
    set({ conn: 'online' });
    authenticate();
    void checkServer(url);
  });
  s.on('disconnect', (reason) => {
    // the internet (or the server) is gone, the TV on the Wi-Fi is still here: keep going
    set({ conn: directLink() ? 'online' : 'offline' });
    // the server closed this connection itself (e.g. the owner changed this account's role):
    // socket.io does not reconnect on its own then — do it, unless access was taken away
    if (reason === 'io server disconnect' && getToken())
      setTimeout(() => {
        if (socket === s && !s.connected) s.connect();
      }, 800);
  });
  s.on('connect_error', () => set({ conn: directLink() ? 'online' : 'offline' }));

  s.on(Events.SYNC, (p: SyncPayload) => {
    const prev = get().user;
    const switched = get().presence.tvId !== p.presence.tvId || prev?.homeId !== p.user?.homeId;
    const accessChanged = prev?.role !== p.user?.role || p.admin?.dictatorMode !== get().admin?.dictatorMode;
    if (switched || accessChanged) {
      dropDirect();
      setPref('selectedTv', p.presence.tvId || 'main');
    }
    set({
      ...(p.user ? { user: p.user } : {}),
      presence: directLink() ? { ...(serverPresence = p.presence), tvConnected: true } : (serverPresence = p.presence),
      player: p.player || { ...EMPTY_PLAYER_STATE },
      playerReceivedAt: Date.now(),
      catalog: p.catalog || [],
      torrents: p.torrents || [],
      idle: p.idle,
      admin: p.admin,
      apps: p.apps ?? null,
      youtube: p.youtube ?? null,
      party: p.party ?? null,
    });
    // another home: its TV has its own music servers
    if ((switched || accessChanged) && prev) {
      set({ musicSources: null });
      loadMusicSources();
      void setupDirect();
      const token = getToken();
      if (token && getPref('bgControl', true)) void startBackgroundControl(get().serverUrl, token, p.presence.tvId);
    }
  });
  tvEvents(s);
  s.on(Events.PARTY, (p: PartyState | null) => set({ party: p || null }));
  s.on(Events.DIRECT_OFFER, () => void setupDirect());
  s.on(Events.PRESENCE, (p: PresenceInfo) => {
    const was = get().presence.tvConnected;
    // the server lost the TV (its internet), the phone still has it over the Wi-Fi
    serverPresence = p;
    set({ presence: directLink() ? { ...p, tvConnected: true } : p });
    // the TV came (back) online: it may listen on the Wi-Fi with a fresh key
    if (p.tvConnected && !was) void setupDirect();
  });
  s.on(Events.ADMIN, (a: AdminState) => {
    const pendingOf = (x: AdminState | null) => x?.server?.pending || [];
    const was = new Set(pendingOf(get().admin).map((x) => x.id));
    const fresh = pendingOf(a).filter((x) => !was.has(x.id));
    // somebody asked for an account while the server admin had the remote open
    if (get().user?.admin && fresh.length) toast(`${fresh[0].name || fresh[0].username || 'Новый пользователь'} ждёт одобрения — Ещё → Настройки`, 'info', 6000);
    set({ admin: a });
  });
  s.on(Events.MUSIC_SOURCES_CHANGED, (m: MusicSource[]) => set({ musicSources: m }));
  s.on(Events.TOAST, (t: { kind?: ToastKind; message: string }) => t?.message && toast(t.message, t.kind || 'info'));
  s.on(Events.ERROR, (e: { message?: string }) => e?.message && toast(e.message, 'error'));
  s.on(Events.KICKED, (e: { reason: string }) => {
    if (e?.reason === 'removed') {
      dropDirect();
      setToken(null);
      set({ auth: 'anon', user: null, kickedReason: 'Доступ к аккаунту закрыт администратором сервера' });
    }
  });
  s.on(Events.LINK_DONE, (p: { token: string }) => {
    if (p?.token && linkWaiter) linkWaiter(p.token);
  });
}

/** What the TV itself pushes — the same through the server and straight over the Wi-Fi. */
function tvEvents(s: Socket): void {
  s.on(Events.APPS_STATE, (a: AppsState) => set({ apps: a }));
  s.on(Events.YOUTUBE_STATE, (y: YoutubeState) => set({ youtube: y }));
  s.on(Events.ANDROID_STATE, (a: AndroidState) => set({ android: a }));
  s.on(Events.PLAYER_STATE, (p: PlayerState) => {
    const o = get().optimistic;
    set({ player: p, playerReceivedAt: Date.now(), optimistic: o && o.until > Date.now() ? o : null });
  });
  s.on(Events.CATALOG, (c: MediaItem[]) => set({ catalog: c }));
  s.on(Events.TORRENTS, (t: TorrentInfo[]) => set({ torrents: t }));
  s.on(Events.IDLE, (i: IdleSettings) => set({ idle: i }));
}

// ---------------------------------------------------------------------------
// Local-first: straight to the TV over the home Wi-Fi (#17)
// ---------------------------------------------------------------------------
// The server vouches for who we are (a short ticket signed with the TV's key); then commands,
// the touchpad and the TV's state go phone ↔ TV directly — faster, and the remote keeps working
// when the internet drops. Desktop browsers also try the TV's loopback listener.
// An HTTPS remote never tries a plain WebSocket on another machine.

const DIRECT_EVENTS = new Set<string>([...TV_REQUEST_EVENTS, Events.INPUT]);
let direct: Socket | null = null;
let directOk = false;
let directTicket = '';
let directTry = 0;
/** what the server last said about the home (true again once the Wi-Fi link is gone) */
let serverPresence: PresenceInfo | null = null;

function directLink(): Socket | null {
  return directOk && direct?.connected ? direct : null;
}

export function dropDirect(): void {
  directTry++;
  directOk = false;
  direct?.removeAllListeners();
  direct?.disconnect();
  direct = null;
  if (get().link !== 'server') set({ link: 'server', conn: socket?.connected ? 'online' : 'offline', ...(serverPresence ? { presence: serverPresence } : {}) });
}

// Only try the advertised loopback port in a desktop browser. The desktop app
// identifies itself before receiving the short-lived direct control ticket.
const desktopBrowser = () => !isNative() && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

function hello(s: Socket, local: boolean): void {
  s.timeout(4000).emit(Events.DIRECT_HELLO, { ticket: directTicket }, (err: Error | null, res: Ack<unknown>) => {
    if (direct !== s) return;
    if (!err && res?.ok) {
      directOk = true;
      set({ link: local ? 'loopback' : 'direct', conn: 'online', presence: { ...get().presence, tvConnected: true } });
    } else {
      // the TV restarted with a new key, or the ticket ran out while the phone slept
      dropDirect();
      setTimeout(() => void setupDirect(), 30000);
    }
  });
}

export async function setupDirect(): Promise<void> {
  if (!socket?.connected || get().auth !== 'authed') return;
  const id = ++directTry;
  const r = await request<DirectInfo>(Events.DIRECT_TICKET, {}, 5000);
  if (id !== directTry) return;
  if (!r.ok || !r.data) return dropDirect();
  const { loopback, urls, ticket } = r.data;
  const candidates: { url: string; instance?: string }[] = [];
  if (loopback && desktopBrowser()) candidates.push({ url: 'http://127.0.0.1:' + loopback.port, instance: loopback.instance });
  if (isNative() || location.protocol === 'http:') candidates.push(...urls.map(url => ({ url })));
  dropDirect();
  directTicket = ticket;
  const mine = ++directTry;
  for (const { url, instance } of candidates) {
    const s = io(url, { transports: ['websocket'], forceNew: true, reconnection: !instance, timeout: instance ? 12000 : 2500 });
    const reached = await new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), instance ? 12500 : 3000);
      const finish = (ok: boolean) => { clearTimeout(timeout); resolve(ok); };
      if (instance) s.once(Events.DIRECT_INSTANCE, value => finish(value === instance));
      else s.once('connect', () => finish(true));
      s.once('connect_error', () => finish(false));
    });
    if (mine !== directTry) {
      s.disconnect();
      return;
    }
    if (!reached) {
      // not on the same Wi-Fi (mobile data, another flat): the server it is
      s.removeAllListeners();
      s.disconnect();
      continue;
    }
    direct = s;
    tvEvents(s);
    // the server is away: the TV's own notices still arrive this way
    s.on(Events.TOAST, (t: { kind?: ToastKind; message: string }) => !socket?.connected && t?.message && toast(t.message, t.kind || 'info'));
    if (!instance) s.on('connect', () => hello(s, false));
    s.on('disconnect', (reason) => {
      if (direct !== s) return;
      directOk = false;
      set({ link: 'server', conn: socket?.connected ? 'online' : 'offline', ...(serverPresence ? { presence: serverPresence } : {}) });
      // the TV ended it (the ticket ran out / the TV restarted): get a new one from the server
      if (instance || reason === 'io server disconnect') setTimeout(() => { if (direct === s) void setupDirect(); }, 500);
    });
    hello(s, !!instance);
    return;
  }
}

/** Which protocol the server speaks (an old one silently drops new commands). */
async function checkServer(url: string): Promise<void> {
  try {
    const res = await fetch(`${url}/api/config`, { cache: 'no-store' });
    const body = (await res.json()) as { protocol?: number };
    set({ serverProtocol: Number(body.protocol) || 1 });
  } catch {
    // offline — check again on the next connect
  }
}

export const serverOutdated = (s: StoreState) => s.serverProtocol !== null && s.serverProtocol < PROTOCOL_VERSION;

// Reconnect instantly when the phone wakes up / the app comes back from background.
// A WebView that was frozen often still believes its websocket is open, so after a
// longer pause the socket is re-created instead of waiting for the ping timeout.
let hiddenAt = 0;
export function resumeConnection(force = false): void {
  if (!socket) return;
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  if (!socket.connected) {
    set({ conn: 'connecting' });
    socket.connect();
  } else if (force || away > 8000) {
    // probe: if the server doesn't answer quickly, reconnect
    let answered = false;
    // with .timeout() the callback also runs when nobody answered — then with an error
    socket.timeout(2500).emit(Events.PING, {}, (err: unknown) => {
      if (!err) answered = true;
    });
    setTimeout(() => {
      if (!answered && socket) {
        set({ conn: 'connecting' });
        socket.disconnect().connect();
      }
    }, 2600);
  }
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else resumeConnection();
  });
  window.addEventListener('online', () => resumeConnection(true));
  window.addEventListener('focus', () => resumeConnection());
  window.addEventListener('pageshow', () => resumeConnection());
  // Capacitor (Android app) lifecycle events
  for (const target of [document, window] as EventTarget[]) {
    target.addEventListener('pause', () => (hiddenAt = Date.now()));
    target.addEventListener('resume', () => resumeConnection(true));
  }
}

// ---------------------------------------------------------------------------
// Auth actions
// ---------------------------------------------------------------------------

export async function signInWithGoogle(credential: string): Promise<void> {
  try {
    const res = await fetch(`${get().serverUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential, ...(pendingInvite ? { invite: pendingInvite } : {}) }),
    });
    const body = (await res.json()) as { ok: boolean; token?: string; error?: string; email?: string };
    if (!body.ok || !body.token) {
      set({ authError: body.error || 'error', deniedEmail: body.email || null, auth: 'anon' });
      return;
    }
    setToken(body.token);
    set({ auth: 'unknown', authError: null, deniedEmail: null });
    authenticate();
  } catch {
    set({ authError: 'network' });
  }
}

async function postAuth(path: string, body: unknown): Promise<boolean> {
  try {
    const res = await fetch(`${get().serverUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(body as object), ...(pendingInvite ? { invite: pendingInvite } : {}) }),
    });
    const out = (await res.json()) as { ok: boolean; token?: string; error?: string };
    if (!out.ok || !out.token) {
      set({ authError: out.error || 'error', auth: 'anon' });
      return false;
    }
    setToken(out.token);
    set({ auth: 'unknown', authError: null, deniedEmail: null, kickedReason: null });
    authenticate();
    return true;
  } catch {
    set({ authError: 'network' });
    return false;
  }
}

export const signInWithPassword = (username: string, password: string) => postAuth('/api/auth/login', { username, password });
export const registerAccount = (username: string, password: string, name?: string) => postAuth('/api/auth/register', { username, password, name });
export const clearAuthError = () => set({ authError: null, deniedEmail: null });

/** Authenticated REST call to the backend. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const res = await fetch(`${get().serverUrl}${path}`, {
      method: init.method || (init.body !== undefined ? 'POST' : 'GET'),
      headers: { Authorization: `Bearer ${getToken() || ''}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    return (await res.json()) as { ok: boolean; data?: T; error?: string };
  } catch {
    return { ok: false, error: 'offline' };
  }
}

export function signInWithToken(token: string): void {
  setToken(token);
  set({ auth: 'unknown' });
  authenticate();
}

export function signOut(): void {
  dropDirect();
  void stopBackgroundControl();
  setToken(null);
  set({ auth: 'anon', user: null, admin: null, musicSources: null });
  connect();
}

export function changeServer(url: string | null): void {
  dropDirect();
  setServerUrl(url);
  set({ serverUrl: getServerUrl() });
  connect();
}

/** Start the "link this device" flow (used by the APK, where Google sign-in can't run in a WebView). */
export async function startDeviceLink(name: string): Promise<LinkStartResult> {
  const s = socket;
  if (!s?.connected) return { ok: false, error: 'offline' };
  return new Promise((resolve) => {
    linkWaiter = (token) => {
      linkWaiter = null;
      signInWithToken(token);
    };
    s.emit(Events.LINK_START, { kind: 'remote', name }, (res: LinkStartResult) => resolve(res));
  });
}

// ---------------------------------------------------------------------------
// Player helpers (optimistic UI)
// ---------------------------------------------------------------------------

function optimistic(patch: Omit<Optimistic, 'until'>, ms = 1500): void {
  set((s) => ({ optimistic: { ...(s.optimistic && s.optimistic.until > Date.now() ? s.optimistic : {}), ...patch, until: Date.now() + ms } }));
}

export function effectivePlayer(s: StoreState): PlayerState {
  const o = s.optimistic;
  if (!o || o.until < Date.now()) return s.player;
  return {
    ...s.player,
    ...(o.status ? { status: o.status } : {}),
    ...(o.position !== undefined ? { position: o.position } : {}),
    ...(o.volume !== undefined ? { volume: o.volume } : {}),
    ...(o.muted !== undefined ? { muted: o.muted } : {}),
  };
}

export async function control(cmd: ControlCommand): Promise<boolean> {
  const p = effectivePlayer(get());
  switch (cmd.type) {
    case 'PLAY_PAUSE':
      if (p.status === 'playing' || p.status === 'paused') optimistic({ status: p.status === 'playing' ? 'paused' : 'playing', position: livePosition(get()) });
      break;
    case 'SEEK':
      optimistic({ position: cmd.position });
      break;
    case 'SEEK_RELATIVE':
      optimistic({ position: Math.max(0, Math.min(p.duration || Infinity, livePosition(get()) + cmd.delta)) });
      break;
    case 'VOLUME':
      optimistic({ volume: cmd.volume, muted: false }, 2500);
      break;
    case 'VOLUME_STEP':
      optimistic({ volume: Math.max(0, Math.min(1, p.volume + cmd.delta)), muted: false }, 2500);
      break;
    case 'MUTE':
      optimistic({ muted: cmd.muted ?? !p.muted });
      break;
  }
  const res = await request(Events.CONTROL, cmd);
  if (!res.ok) {
    set({ optimistic: null });
    toast(errorText(res.error), 'error');
  }
  return res.ok;
}

/** Position interpolated since the last state update. */
export function livePosition(s: StoreState): number {
  const p = effectivePlayer(s);
  const o = s.optimistic;
  if (o && o.until > Date.now() && o.position !== undefined) return o.position;
  if (p.status !== 'playing') return p.position;
  const elapsed = (Date.now() - s.playerReceivedAt) / 1000;
  const pos = p.position + elapsed;
  return p.duration > 0 ? Math.min(pos, p.duration) : pos;
}

export const isOwner = (s: StoreState) => s.user?.role === 'owner';

// ---------------------------------------------------------------------------
// Remote input (touchpad / keyboard): batched, fire-and-forget
// ---------------------------------------------------------------------------

let inputQueue: InputEvent[] = [];
let inputTimer: ReturnType<typeof setTimeout> | null = null;

function flushInput(): void {
  inputTimer = null;
  if (!inputQueue.length) return;
  const events = inputQueue;
  inputQueue = [];
  // pure mouse movement goes "volatile": when the link is busy, stale moves are dropped instead of
  // piling up; clicks / keys / text are always delivered
  const s = directLink() || socket;
  if (events.every((e) => e.t === 'move')) s?.volatile.emit(Events.INPUT, { events });
  else s?.emit(Events.INPUT, { events });
}

export function sendInput(e: InputEvent, immediate = false): void {
  const last = inputQueue[inputQueue.length - 1];
  if (e.t === 'move' && last?.t === 'move') {
    last.dx += e.dx;
    last.dy += e.dy;
  } else inputQueue.push(e);
  if (immediate || e.t !== 'move') {
    if (inputTimer) clearTimeout(inputTimer);
    flushInput();
  } else if (!inputTimer) inputTimer = setTimeout(flushInput, 16);
}

export const youtubeOpen = (s: StoreState) => s.player.source === 'youtube' || !!s.youtube?.open;
