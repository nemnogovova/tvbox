import { defineConfig } from 'vitest/config';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  resolve: {
    alias: { '@tvbox/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) },
  },
  test: { include: ['electron/core/core.test.ts', 'electron/core/catalog.test.ts', 'electron/core/indexer.test.ts', 'electron/core/trackers.test.ts', 'electron/core/previews.test.ts', 'electron/core/preparation.test.ts', 'electron/core/torrents.test.ts', 'electron/core/apps.test.ts', 'electron/core/apps.test.ts', 'electron/core/display.test.ts', 'electron/core/tv-audio.test.ts', 'electron/core/sponsorblock.test.ts', 'electron/core/monitor.test.ts', 'electron/core/iptv.test.ts', 'electron/platform/linux.test.ts', 'electron/core/local-server.test.ts', 'electron/core/android.test.ts', 'electron/core/direct.test.ts', 'electron/core/home-feed.test.ts'], environment: 'node' },
});
