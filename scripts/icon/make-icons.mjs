// Draws every TVBox icon from one geometry: a softly rounded isometric cube.
//   node scripts/icon/make-icons.mjs        (needs Playwright's Chromium to render PNGs)
// mark.svg — the cube alone, transparent: the interface, favicons, the TV
// app icons — the cube on the brand's dark tile: PWA, iOS, Android adaptive, Windows
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

/** A polygon with rounded corners: each corner becomes a quadratic curve r px long on both sides. */
function rounded(pts, r) {
  const n = pts.length;
  let d = '';
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const a = pts[(i - 1 + n) % n];
    const b = pts[(i + 1) % n];
    const toward = (q, len) => {
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const l = Math.hypot(dx, dy);
      return [p[0] + (dx / l) * len, p[1] + (dy / l) * len];
    };
    const s = toward(a, r);
    const e = toward(b, r);
    d += `${i === 0 ? 'M' : 'L'}${s[0].toFixed(1)} ${s[1].toFixed(1)} Q${p[0]} ${p[1]} ${e[0].toFixed(1)} ${e[1].toFixed(1)} `;
  }
  return `${d}Z`;
}

// isometric cube around (256,264), edge 150
const T = [256, 114], RT = [386, 189], RB = [386, 339], B = [256, 414], LB = [126, 339], LT = [126, 189], C = [256, 264];
const hull = rounded([T, RT, RB, B, LB, LT], 30);
const poly = (pts) => `M${pts.map((p) => p.join(' ')).join(' L')} Z`;

/** The cube; `scale` around its centre, `dy` to sit it optically in the middle. */
function cube(scale = 1, dy = 0, id = 'c') {
  return `
  <defs>
    <linearGradient id="${id}t" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffa47e"/><stop offset="1" stop-color="#ff6a2f"/></linearGradient>
    <linearGradient id="${id}l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#454b5a"/><stop offset="1" stop-color="#2a2f3b"/></linearGradient>
    <linearGradient id="${id}r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c313d"/><stop offset="1" stop-color="#1b1e27"/></linearGradient>
    <clipPath id="${id}h"><path d="${hull}"/></clipPath>
  </defs>
  <g transform="translate(256 ${264 + dy}) scale(${scale}) translate(-256 -264)">
    <g clip-path="url(#${id}h)">
      <path d="${poly([T, RT, C, LT])}" fill="url(#${id}t)"/>
      <path d="${poly([LT, C, B, LB])}" fill="url(#${id}l)"/>
      <path d="${poly([RT, C, B, RB])}" fill="url(#${id}r)"/>
      <path d="M256 264 L256 414" stroke="#ff7a45" stroke-opacity="0.28" stroke-width="3"/>
    </g>
    <path d="M241 168 L279 189 L241 210 Z" fill="#14161d" stroke="#14161d" stroke-width="10" stroke-linejoin="round" opacity="0.82"/>
  </g>`;
}

const svg = (body, bg = '', box = '0 0 512 512') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${bg}${body}\n</svg>\n`;
const tile = (rx) => `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#181b23"/><stop offset="1" stop-color="#0b0c10"/></linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.4" r="0.55"><stop offset="0" stop-color="#ff7a45" stop-opacity="0.28"/><stop offset="1" stop-color="#ff7a45" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="512" height="512" rx="${rx}" fill="url(#bg)"/>
  <rect width="512" height="512" rx="${rx}" fill="url(#glow)"/>`;

// the mark has no margins of its own: the cube fills its box like a letter fills a line
const mark = svg(`<!-- TVBox: the computer becomes a small box; its lit face is the TV -->${cube(1, -8)}`, '', '98 96 316 316');
const appRounded = svg(cube(0.94, -6), tile(116)); // PWA "any", Windows
const appSquare = svg(cube(0.94, -6), tile(0)); // iOS / maskable (the system rounds it)
const adaptiveFg = svg(cube(1.02, -4)); // Android: only the middle 66% is safe — the cube stays inside it
const adaptiveBg = svg('', tile(0));

const out = {
  'apps/remote-client/public/icons/icon.svg': mark,
  'apps/remote-client/public/icons/icon-maskable.svg': appSquare,
  'apps/tv-client/public/icon.svg': mark,
  'scripts/icon/app.svg': appRounded,
};
for (const [f, s] of Object.entries(out)) fs.writeFileSync(path.join(root, f), s);

const png = [
  ['apps/remote-client/public/icons/icon-192.png', appRounded, 192],
  ['apps/remote-client/public/icons/icon-512.png', appRounded, 512],
  ['apps/remote-client/public/icons/icon-maskable-512.png', appSquare, 512],
  ['apps/remote-client/public/icons/apple-touch-icon.png', appSquare, 180],
  ['apps/remote-client/native-android/icon/ic_launcher_foreground.png', adaptiveFg, 432],
  ['apps/remote-client/native-android/icon/ic_launcher_background.png', adaptiveBg, 432],
  ['apps/remote-client/native-android/icon/ic_launcher_legacy.png', appRounded, 192],
  ['apps/tv-client/build/icon.png', appRounded, 512],
];
fs.mkdirSync(path.join(root, 'apps/remote-client/native-android/icon'), { recursive: true });
const { chromium } = require('playwright');
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [f, s, size] of png) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${s.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: path.join(root, f), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
await browser.close();
console.log('icons written');
