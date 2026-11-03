import fs from 'node:fs';
import { build } from 'esbuild';

// Native / asset-carrying packages stay external and are shipped in node_modules.
const external = ['electron', 'webtorrent', 'sql.js', 'ffmpeg-static', 'bufferutil', 'utf-8-validate', 'utp-native'];

await build({
  entryPoints: ['electron/main.ts', 'electron/preload.ts', 'electron/youtube-preload.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external,
  outdir: 'dist-electron',
  sourcemap: false,
  logLevel: 'info',
});

// The TV app embeds the server for the no-internet mode. Its stand-alone start-up (index.ts, for Docker)
// must never end up in the bundle: inside Electron it would start at once and crash on the read-only app.asar.
const main = fs.readFileSync('dist-electron/main.js', 'utf-8');
if (main.includes('[tvbox] listening on') || /require\.main\s*===\s*module/.test(main)) {
  console.error('\n[build] dist-electron/main.js contains a stand-alone server start-up: import backend/src/server, not backend/src/index');
  process.exit(1);
}
