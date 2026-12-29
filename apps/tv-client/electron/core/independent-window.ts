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
