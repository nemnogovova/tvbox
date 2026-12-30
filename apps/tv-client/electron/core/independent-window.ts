import type { BrowserWindow, Rectangle } from 'electron';

// A maximized window stops at the Windows taskbar. Enter native fullscreen
// after positioning on the TV, keeping keyboard focus on the working desktop.
export function showIndependent(win: BrowserWindow, target: Rectangle) {
  win.setFocusable(false);
  const b = win.getBounds();
  if (!win.isFullScreen() || b.x !== target.x || b.y !== target.y ||
      b.width !== target.width || b.height !== target.height) {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    win.setBounds(target);
    win.setFullScreen(true);
  }
  win.setAlwaysOnTop(true, 'screen-saver');
  win.showInactive();
}

/**
 * The taskbar is "always on top" too, and Windows lifts it over TVBox again whenever the desktop on
 * the other screen is used. moveTop() neither moves the window nor takes the focus.
 */
export function keepAboveTaskbar(win: () => BrowserWindow | null, active: () => boolean, every = 1000): NodeJS.Timeout {
  return setInterval(() => {
    const w = win();
    if (w && !w.isDestroyed() && active() && w.isVisible() && !w.isMinimized() && w.isAlwaysOnTop()) w.moveTop();
  }, every);
}
