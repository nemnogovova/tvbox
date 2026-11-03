import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RawAppsListing, RawWindow } from '../core/desktop';
import { SystemVolume, powerAction } from '../core/system';
import type { AppSource, DesktopAdapter, Platform } from './types';

/**
 * Linux (X11): xdotool moves the mouse and types, wmctrl lists and arranges windows, programs
 * come from the .desktop files of the system and the user, games from Steam.
 * On Wayland or without these tools the touchpad says why it does not work (like on Windows).
 */

// ------------------------------------------------------------------ pure helpers (tested)

/** TVBox key names → X keysyms */
const KEYSYM: Record<string, string> = {
  enter: 'Return',
  escape: 'Escape',
  backspace: 'BackSpace',
  tab: 'Tab',
  space: 'space',
  delete: 'Delete',
  insert: 'Insert',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  pagedown: 'Next',
  win: 'super',
  alt: 'alt',
  ctrl: 'ctrl',
  shift: 'shift',
  volumeup: 'XF86AudioRaiseVolume',
  volumedown: 'XF86AudioLowerVolume',
  mute: 'XF86AudioMute',
  playpause: 'XF86AudioPlay',
  printscreen: 'Print',
};
for (let i = 1; i <= 12; i++) KEYSYM[`f${i}`] = `F${i}`;

export function keysym(key: string): string | null {
  const k = key.toLowerCase();
  if (KEYSYM[k]) return KEYSYM[k];
  if (/^[a-z0-9]$/.test(k)) return k;
  return null;
}

/** "a+b" combination for `xdotool key` */
export function keyCombo(key: string, mods: string[] = []): string | null {
  const k = keysym(key);
  if (!k) return null;
  const m = mods.map((x) => keysym(x)).filter((x): x is string => !!x);
  return [...m, k].join('+');
}

/** `wmctrl -lpx` → windows (the active and minimized ones are filled in separately). */
export function parseWmctrl(text: string): { id: string; pid: number; cls: string; title: string }[] {
  const out: { id: string; pid: number; cls: string; title: string }[] = [];
  for (const line of text.split('\n')) {
    // 0x02a00003  0 12345  xterm.XTerm  host Title words
    const m = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+\S+\s?(.*)$/i.exec(line.trim());
    if (!m) continue;
    if (m[2] === '-1') continue; // sticky panels / docks
    out.push({ id: String(parseInt(m[1], 16)), pid: Number(m[3]), cls: m[4], title: m[5] || '' });
  }
  return out;
}

export interface DesktopEntry {
  key: string;
  name: string;
  exec: string;
  icon?: string;
  dir?: string;
  hidden?: boolean;
  categories: string[];
}

/** A .desktop file: the [Desktop Entry] group, localized name, Exec without field codes. */
export function parseDesktopFile(text: string, file: string, lang = 'ru'): DesktopEntry | null {
  const lines = text.split(/\r?\n/);
  const kv: Record<string, string> = {};
  let inEntry = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inEntry = line === '[Desktop Entry]';
      continue;
    }
    if (!inEntry || !line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    kv[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  if (kv.Type !== 'Application' || !kv.Exec) return null;
  if (/^true$/i.test(kv.NoDisplay || '') || /^true$/i.test(kv.Hidden || '') || /^true$/i.test(kv.Terminal || '')) return null;
  const name = kv[`Name[${lang}]`] || kv[`Name[${lang}_${lang.toUpperCase()}]`] || kv.Name;
  if (!name) return null;
  const exec = kv.Exec.replace(/\s*%[fFuUdDnNickvm]/g, '').replace(/%%/g, '%').trim();
  if (!exec) return null;
  const categories = (kv.Categories || '').split(';').filter(Boolean);
  // settings panels, terminals, system tools: there, but hidden until wanted
  const hidden = categories.some((c) => /^(Settings|System|Development|TerminalEmulator|Monitor|PackageManager)$/.test(c));
  return { key: path.basename(file, '.desktop'), name, exec, icon: kv.Icon || undefined, dir: kv.Path || undefined, hidden, categories };
}

/** Exec line → argv (quotes as in the Desktop Entry spec). */
export function splitExec(exec: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote = false;
  let any = false;
  for (let i = 0; i < exec.length; i++) {
    const c = exec[i];
    if (quote) {
      if (c === '\\' && i + 1 < exec.length && /["`$\\]/.test(exec[i + 1])) cur += exec[++i];
      else if (c === '"') quote = false;
      else cur += c;
    } else if (c === '"') {
      quote = true;
      any = true;
    } else if (/\s/.test(c)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else cur += c;
  }
  if (cur || any) out.push(cur);
  return out;
}

// ------------------------------------------------------------------ the adapter

/** xdotool reads text in the process locale: without UTF-8 every non-ASCII letter is lost */
const UTF8_ENV = /utf-?8/i.test(`${process.env.LC_ALL || ''}${process.env.LC_CTYPE || ''}${process.env.LANG || ''}`) ? process.env : { ...process.env, LC_ALL: 'C.UTF-8' };

const run = (cmd: string, args: string[], timeout = 6000): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 2 * 1024 * 1024, env: UTF8_ENV }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

/** Terminals paste with Ctrl+Shift+V, everything else with Ctrl+V. */
export const TERMINAL_CLASS = /(xterm|uxterm|gnome-terminal|konsole|alacritty|kitty|tilix|terminator|urxvt|xfce4-terminal|wezterm|foot|st-256color)/i;

export interface Clipboard {
  readText(): string;
  writeText(s: string): void;
}

const has = (cmd: string): boolean =>
  (process.env.PATH || '').split(':').some((d) => {
    try {
      fs.accessSync(path.join(d, cmd), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

export class LinuxDesktop implements DesktopAdapter {
  readonly available: boolean;
  failure: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private moveX = 0;
  private moveY = 0;
  private moveTimer: NodeJS.Timeout | null = null;

  constructor(private readonly clipboard?: Clipboard) {
    const x11 = !!process.env.DISPLAY;
    const tools = has('xdotool') && has('wmctrl');
    this.available = x11 && tools;
    if (!x11) this.failure = process.env.WAYLAND_DISPLAY ? 'Управление мышью пока работает только в X11-сеансе, не в Wayland' : 'Нет графического сеанса (DISPLAY)';
    else if (!tools) this.failure = 'Установите xdotool и wmctrl: sudo apt install xdotool wmctrl';
  }

  get isReady(): boolean {
    return this.available;
  }

  warm(): void {
    // nothing to start
  }

  dispose(): void {
    if (this.moveTimer) clearTimeout(this.moveTimer);
  }

  /** xdotool calls one after another (a burst of touchpad events must not reorder). */
  private xdo(args: string[]): Promise<void> {
    if (!this.available) return Promise.resolve();
    const p = this.queue.then(() => run('xdotool', args).then(() => undefined));
    this.queue = p.catch(() => undefined);
    return p.catch((e) => {
      console.warn('[desktop] xdotool', args[0], (e as Error).message);
    });
  }

  // ---- windows
  async windows(selfPid = process.pid): Promise<RawWindow[]> {
    if (!this.available) return [];
    let list: ReturnType<typeof parseWmctrl> = [];
    let active = '';
    try {
      list = parseWmctrl(await run('wmctrl', ['-lpx']));
      active = (await run('xdotool', ['getactivewindow']).catch(() => '')).trim();
    } catch {
      return [];
    }
    const out: RawWindow[] = [];
    for (const w of list) {
      if (w.pid === selfPid) continue;
      let min = false;
      try {
        min = /_NET_WM_STATE_HIDDEN/.test(await run('xprop', ['-id', w.id, '_NET_WM_STATE'], 2000));
      } catch {
        // no xprop: never minimized
      }
      let exe = '';
      try {
        exe = fs.readlinkSync(`/proc/${w.pid}/exe`);
      } catch {
        // another user's process
      }
      out.push({ hwnd: w.id, pid: w.pid, title: w.title, exe, cls: w.cls, fg: w.id === active, min });
    }
    return out;
  }

  async close(id: string): Promise<boolean | null> {
    return run('wmctrl', ['-i', '-c', hex(id)]).then(() => true, () => false);
  }

  async focus(id: string): Promise<boolean | null> {
    return run('wmctrl', ['-i', '-a', hex(id)]).then(() => true, () => false);
  }

  async windowState(id: string, state: 'maximize' | 'minimize' | 'restore'): Promise<boolean | null> {
    if (state === 'minimize') return this.xdo(['windowminimize', id]).then(() => true);
    const op = state === 'maximize' ? 'add' : 'remove';
    return run('wmctrl', ['-i', '-r', hex(id), '-b', `${op},maximized_vert,maximized_horz`]).then(() => true, () => false);
  }

  async borderless(id: string): Promise<string | null> {
    return run('wmctrl', ['-i', '-r', hex(id), '-b', 'add,fullscreen']).then(() => 'ok', () => null);
  }

  async launch(file: string, args?: string, dir?: string): Promise<number> {
    // a .desktop Exec line comes as file="exec:<line>"
    let argv: string[];
    if (file.startsWith('exec:')) argv = splitExec(file.slice(5));
    else if (/^[a-z][a-z0-9+.-]*:/i.test(file)) argv = ['xdg-open', file];
    else argv = [file, ...(args ? splitExec(args) : [])];
    if (!argv.length) throw new Error('launch_failed');
    return new Promise((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), { cwd: dir && fs.existsSync(dir) ? dir : os.homedir(), detached: true, stdio: 'ignore' });
      child.once('error', () => reject(new Error('launch_failed')));
      child.once('spawn', () => {
        child.unref();
        resolve(child.pid || 0);
      });
    });
  }

  // ---- input
  move(dx: number, dy: number): void {
    // many small moves in a row: one xdotool call every few ms with the sum
    this.moveX += dx;
    this.moveY += dy;
    if (this.moveTimer) return;
    this.moveTimer = setTimeout(() => {
      this.moveTimer = null;
      const x = Math.round(this.moveX);
      const y = Math.round(this.moveY);
      this.moveX -= x;
      this.moveY -= y;
      if (x || y) void this.xdo(['mousemove_relative', '--', String(x), String(y)]);
    }, 12);
  }

  button(b: 'left' | 'right' | 'middle', down: boolean): void {
    void this.xdo([down ? 'mousedown' : 'mouseup', btn(b)]);
  }

  click(b: 'left' | 'right' | 'middle' = 'left', double = false): void {
    void this.xdo(['click', ...(double ? ['--repeat', '2', '--delay', '80'] : []), btn(b)]);
  }

  wheel(dy: number, dx = 0): void {
    // X buttons 4/5 — up/down, 6/7 — left/right; one click per ~1 notch (Windows delta 120)
    const steps = (v: number) => Math.min(15, Math.max(1, Math.round(Math.abs(v) / 120) || 1));
    if (dy) void this.xdo(['click', '--repeat', String(steps(dy)), dy > 0 ? '4' : '5']);
    if (dx) void this.xdo(['click', '--repeat', String(steps(dx)), dx > 0 ? '7' : '6']);
  }

  key(key: string, mods: string[] = []): boolean {
    const combo = keyCombo(key, mods);
    if (!combo) return false;
    void this.xdo(['key', '--clearmodifiers', combo]);
    return true;
  }

  text(s: string): void {
    if (!s) return;
    const t = s.slice(0, 2000);
    // Latin text is typed key by key; anything else (Cyrillic, emoji) is pasted: typing it makes
    // xdotool remap keys on the fly and programs lose letters
    if (/^[\x20-\x7e\n\t]*$/.test(t) || !this.clipboard) {
      void this.xdo(['type', '--delay', '8', '--', t]);
      return;
    }
    void this.paste(t);
  }

  private async paste(t: string): Promise<void> {
    const clip = this.clipboard!;
    let before = '';
    try {
      before = clip.readText();
    } catch {
      // empty
    }
    clip.writeText(t);
    const active = (await run('xdotool', ['getactivewindow']).catch(() => '')).trim();
    const cls = active ? await run('xprop', ['-id', active, 'WM_CLASS'], 2000).catch(() => '') : '';
    await this.xdo(['key', '--clearmodifiers', TERMINAL_CLASS.test(cls) ? 'ctrl+shift+v' : 'ctrl+v']);
    // give the program a moment to read it, then put the user's clipboard back
    setTimeout(() => {
      try {
        if (clip.readText() === t) clip.writeText(before);
      } catch {
        // ignore
      }
    }, 800);
  }
}

const btn = (b: 'left' | 'right' | 'middle') => (b === 'left' ? '1' : b === 'middle' ? '2' : '3');
const hex = (id: string) => '0x' + Number(id).toString(16).padStart(8, '0');

// ------------------------------------------------------------------ programs

const APP_DIRS = () => [
  path.join(os.homedir(), '.local', 'share', 'applications'),
  '/usr/local/share/applications',
  '/usr/share/applications',
  '/var/lib/flatpak/exports/share/applications',
  path.join(os.homedir(), '.local', 'share', 'flatpak', 'exports', 'share', 'applications'),
  '/var/lib/snapd/desktop/applications',
];

/** An icon name → a file (hicolor theme, pixmaps); absolute paths as they are. */
export function findIcon(icon?: string): string | undefined {
  if (!icon) return undefined;
  if (path.isAbsolute(icon)) return fs.existsSync(icon) ? icon : undefined;
  const sizes = ['256x256', '128x128', '96x96', '64x64', '48x48', 'scalable'];
  const bases = [path.join(os.homedir(), '.local', 'share', 'icons'), '/usr/share/icons', '/var/lib/flatpak/exports/share/icons'];
  for (const base of bases) {
    for (const size of sizes) {
      for (const ext of ['png', 'svg']) {
        const p = path.join(base, 'hicolor', size, 'apps', `${icon}.${ext}`);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const ext of ['png', 'svg', 'xpm']) {
    const p = path.join('/usr/share/pixmaps', `${icon}.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

export const linuxApps: AppSource = {
  async collect() {
    const seen = new Set<string>();
    const native: NonNullable<RawAppsListing['native']> = [];
    const lang = (process.env.LANG || 'ru').slice(0, 2);
    for (const dir of APP_DIRS()) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop'));
      } catch {
        continue;
      }
      for (const f of files) {
        // the user's own entry overrides the system one of the same name
        if (seen.has(f)) continue;
        seen.add(f);
        try {
          const e = parseDesktopFile(fs.readFileSync(path.join(dir, f), 'utf-8'), f, lang);
          if (!e) continue;
          native.push({
            key: `desktop:${e.key}`,
            name: e.name,
            target: `exec:${e.exec}`,
            dir: e.dir,
            icon: findIcon(e.icon),
            hidden: e.hidden,
            kind: /steam:\/\/rungameid/.test(e.exec) || e.categories.includes('Game') ? 'steam' : 'desktop',
          });
        } catch {
          // unreadable entry
        }
      }
    }
    const steam = [path.join(os.homedir(), '.steam', 'steam'), path.join(os.homedir(), '.local', 'share', 'Steam')].find((p) => fs.existsSync(path.join(p, 'steamapps'))) || null;
    return { native, steamPath: steam };
  },
};

export function createLinux(): Platform {
  return {
    id: 'linux',
    name: 'Linux',
    // Electron's clipboard (loaded here so the tests of this file run without Electron)
    desktop: new LinuxDesktop(require('electron').clipboard as Clipboard),
    apps: linuxApps,
    volume: new SystemVolume(),
    power: powerAction,
  };
}
