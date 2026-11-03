import { loadDotEnv } from './config';
import { createServer } from './server';

export { createServer, type TvboxServer } from './server';

if (require.main === module) {
  loadDotEnv();
  const server = createServer();
  server
    .listen()
    .then((port) => {
      const c = server.config;
      console.log(`[tvbox] listening on :${port} (${c.publicUrl})`);
      console.log(`[tvbox] admin=${c.ownerEmail || c.ownerUsername || '(first account)'} homes=${server.store.homes.length} registration=${server.store.registration} google=${c.googleClientId ? 'on' : 'OFF'} turn=${c.turnSecret ? 'on' : 'off'}`);
    })
    .catch((err) => {
      console.error('[tvbox] failed to start', err);
      process.exit(1);
    });
  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
