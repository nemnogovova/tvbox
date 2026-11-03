import { describe, it, expect } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { LinuxDesktop, keyCombo, keysym, parseDesktopFile, parseWmctrl, splitExec } from './linux';
import { createPlatform } from './index';

describe('Linux adapter helpers', () => {
  it('maps TVBox key names to X keysyms', () => {
    expect(keysym('enter')).toBe('Return');
    expect(keysym('F11')).toBe('F11');
    expect(keysym('a')).toBe('a');
    expect(keysym('weird')).toBeNull();
    expect(keyCombo('tab', ['alt'])).toBe('alt+Tab');
    expect(keyCombo('f', ['ctrl', 'shift'])).toBe('ctrl+shift+f');
    expect(keyCombo('nope')).toBeNull();
  });

  it('parses wmctrl -lpx', () => {
    const text = `0x02a00003  0 4242   xterm.XTerm           box Терминал
0x01e00007 -1 900    plank.Plank           box plank
0x03000004  0 5151   steam.Steam           box Steam`;
    expect(parseWmctrl(text)).toEqual([
      { id: String(0x02a00003), pid: 4242, cls: 'xterm.XTerm', title: 'Терминал' },
      { id: String(0x03000004), pid: 5151, cls: 'steam.Steam', title: 'Steam' },
    ]);
  });

  it('reads .desktop entries: localized names, no field codes, junk skipped', () => {
    const vlc = `[Desktop Entry]
Type=Application
Name=VLC media player
Name[ru]=Медиаплеер VLC
Exec=/usr/bin/vlc --started-from-file %U
Icon=vlc
Categories=AudioVideo;Player;

[Desktop Action new]
Name=Ignored
Exec=vlc --other`;
    expect(parseDesktopFile(vlc, '/usr/share/applications/vlc.desktop')).toMatchObject({
      key: 'vlc',
      name: 'Медиаплеер VLC',
      exec: '/usr/bin/vlc --started-from-file',
      icon: 'vlc',
      hidden: false,
    });
    expect(parseDesktopFile('[Desktop Entry]\nType=Application\nName=X\nExec=x\nNoDisplay=true', 'x.desktop')).toBeNull();
    expect(parseDesktopFile('[Desktop Entry]\nType=Link\nName=X\nURL=http://x', 'x.desktop')).toBeNull();
    expect(parseDesktopFile('[Desktop Entry]\nType=Application\nName=Top\nExec=htop\nTerminal=true', 'htop.desktop')).toBeNull();
    expect(parseDesktopFile('[Desktop Entry]\nType=Application\nName=Settings\nExec=gnome-control-center\nCategories=Settings;', 's.desktop')?.hidden).toBe(true);
  });

  it('splits Exec lines like the spec says', () => {
    expect(splitExec('steam steam://rungameid/570')).toEqual(['steam', 'steam://rungameid/570']);
    expect(splitExec('"/opt/My Game/run.sh" --windowed "a \\"b\\""')).toEqual(['/opt/My Game/run.sh', '--windowed', 'a "b"']);
    expect(splitExec('  env  FOO=1   app  ')).toEqual(['env', 'FOO=1', 'app']);
    expect(splitExec('app ""')).toEqual(['app', '']);
  });

  it('every OS gets a platform; unknown ones say honestly what does not work', () => {
    const mac = createPlatform('darwin');
    expect(mac.name).toBe('macOS');
    expect(mac.desktop.available).toBe(false);
    expect(mac.desktop.failure).toMatch(/не поддерживается/);
    expect(createPlatform('linux').name).toBe('Linux');
  });
});

/** Real X11: a window manager, a program launched, its window found, arranged and closed. */
const hasX = (() => {
  if (!process.env.DISPLAY) return false;
  try {
    execFileSync('xdotool', ['version']);
    execFileSync('wmctrl', ['-m']);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasX)('LinuxDesktop on a real X server', () => {
  it('launches a program, sees its window, focuses, fullscreens and closes it', async () => {
    const d = new LinuxDesktop();
    expect(d.available).toBe(true);
    const before = new Set((await d.windows()).map((w) => w.hwnd));
    const pid = await d.launch('exec:xterm -T "TVBox test window"');
    expect(pid).toBeGreaterThan(0);
    let win: Awaited<ReturnType<LinuxDesktop['windows']>>[number] | undefined;
    for (let i = 0; i < 40 && !win; i++) {
      await new Promise((r) => setTimeout(r, 150));
      win = (await d.windows()).find((w) => !before.has(w.hwnd) && w.pid === pid);
    }
    expect(win).toBeTruthy();
    expect(win!.pid).toBe(pid);
    expect(await d.focus(win!.hwnd)).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect((await d.windows()).find((w) => w.hwnd === win!.hwnd)?.fg).toBe(true);
    expect(await d.borderless(win!.hwnd)).toBe('ok');
    const state = execFileSync('xprop', ['-id', win!.hwnd, '_NET_WM_STATE']).toString();
    expect(state).toMatch(/FULLSCREEN/);
    // typing goes to the focused program, keys and the mouse do not throw
    d.text('echo hi');
    expect(d.key('enter')).toBe(true);
    d.move(15, 10);
    d.click('left');
    expect(await d.close(win!.hwnd)).toBe(true);
    let gone = false;
    for (let i = 0; i < 30 && !gone; i++) {
      await new Promise((r) => setTimeout(r, 150));
      gone = !(await d.windows()).some((w) => w.hwnd === win!.hwnd);
    }
    expect(gone).toBe(true);
    void spawn;
  }, 20_000);

  it('Cyrillic reaches the program whole (pasted, not typed)', async () => {
    const fs = await import('node:fs');
    const out = `/tmp/tvbox-paste-${process.pid}.txt`;
    let clip = 'старый буфер';
    const d = new LinuxDesktop({ readText: () => clip, writeText: (s) => (clip = s) });
    // a terminal can not read our fake clipboard, so give it the X selection too
    const realClip = {
      readText: () => clip,
      writeText: (s: string) => {
        clip = s;
        execFileSync('xclip', ['-selection', 'clipboard'], { input: s, stdio: ['pipe', 'ignore', 'ignore'] });
      },
    };
    const dx = new LinuxDesktop(realClip);
    // plain xterm has no Ctrl+Shift+V; give it the binding every modern terminal has
    const pid = await d.launch(`exec:env LC_ALL=C.UTF-8 xterm -u8 -xrm "XTerm*VT100.translations: #override Ctrl Shift <Key>V: insert-selection(CLIPBOARD)" -e sh -c "cat > ${out}"`);
    let win: Awaited<ReturnType<LinuxDesktop['windows']>>[number] | undefined;
    for (let i = 0; i < 40 && !win; i++) {
      await new Promise((r) => setTimeout(r, 150));
      win = (await d.windows()).find((w) => w.pid === pid);
    }
    expect(win).toBeTruthy();
    await d.focus(win!.hwnd);
    await new Promise((r) => setTimeout(r, 300));
    dx.text('Привет ёЁ, мир');
    await new Promise((r) => setTimeout(r, 600));
    d.key('enter');
    await new Promise((r) => setTimeout(r, 1200));
    // the user's clipboard is put back
    expect(clip).toBe('старый буфер');
    await d.close(win!.hwnd);
    await new Promise((r) => setTimeout(r, 500));
    expect(fs.readFileSync(out, 'utf8')).toBe('Привет ёЁ, мир\n');
  }, 20_000);
});
