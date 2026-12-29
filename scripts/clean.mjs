// Removes build folders before a build: Vite's own cleaning silently does nothing in Node 24
// when the path is not ASCII, so old files piled up in the apps.   node clean.mjs dist [...]
import fs from 'node:fs';
import path from 'node:path';

for (const dir of process.argv.slice(2)) await fs.promises.rm(path.resolve(dir), { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
