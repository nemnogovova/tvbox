// The server itself, without the "start when run directly" part: the TV app embeds it (no-internet mode),
// and a bundled copy must never start a second server on its own (index.ts does that for Docker).
import http from 'node:http';
import type { Server } from 'socket.io';
import { loadConfig, type BackendConfig } from './config';
import { JsonStore } from './store';
import { AuthService, createGoogleVerifier, type GoogleVerifier } from './auth';
import { createApp } from './app';
import { createHub, type Hub } from './hub';

export interface TvboxServer {
  config: BackendConfig;
  httpServer: http.Server;
  io: Server;
  hub: Hub;
  store: JsonStore;
  auth: AuthService;
  listen: (port?: number) => Promise<number>;
  close: () => Promise<void>;
}

export function createServer(
  env: NodeJS.ProcessEnv = process.env,
  opts: { verifyGoogle?: GoogleVerifier; tvTimeoutMs?: number; fetch?: typeof fetch } = {},
): TvboxServer {
  const config = loadConfig(env);
  const store = new JsonStore(config.dataDir, { ownerEmail: config.ownerEmail, ownerUsername: config.ownerUsername });
  const auth = new AuthService(config, store, opts.verifyGoogle ?? createGoogleVerifier(config.googleClientId));
  let hub: Hub | null = null;
  const app = createApp(config, auth, store, () => hub, { fetch: opts.fetch });
  const httpServer = http.createServer(app);
  hub = createHub(httpServer, { config, store, auth, tvTimeoutMs: opts.tvTimeoutMs });
  const io = hub.io;

  return {
    config,
    httpServer,
    io,
    hub,
    store,
    auth,
    listen: (port = config.port) =>
      new Promise<number>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, () => {
          httpServer.removeListener('error', reject);
          const addr = httpServer.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        io.close(() => resolve());
      }),
  };
}
