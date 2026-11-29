/**
 * The local conductor's HTTP API, mounted on the dev server.
 *
 *   GET /api/providers          → providers, what's installed, and your prefs
 *   PUT /api/providers/prefs    body: ProviderPrefs
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { PROVIDERS } from '../../src/core/providers';
import { readJson, sendError, sendJson } from '../http';
import { detectProviders, Exec, realExec } from './detect';
import { readPrefs, writePrefs } from './prefs';

export function createConductor(root: string, exec: Exec = realExec) {
  return {
    async getProviders() {
      const [status, prefs] = await Promise.all([detectProviders(exec), readPrefs(root)]);
      return { providers: status.map((s) => ({ ...PROVIDERS[s.id], ...s })), prefs };
    },
    setPrefs: (body: unknown) => writePrefs(root, body),
  };
}

export function conductorApi(): Plugin {
  return {
    name: 'guildhall-conductor',
    configureServer(server) {
      const c = createConductor(server.config.root);
      server.middlewares.use('/api/providers', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          if (req.method === 'GET' && (req.url === '/' || req.url === '')) return sendJson(res, 200, await c.getProviders());
          if (req.method === 'PUT' && req.url === '/prefs') return sendJson(res, 200, await c.setPrefs(await readJson(req)));
          next();
        } catch (e) {
          sendError(res, e);
        }
      });
    },
  };
}
