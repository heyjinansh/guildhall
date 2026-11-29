/**
 * The local conductor's HTTP API, mounted on the dev server.
 *
 *   GET  /api/providers          → providers, what's installed, and your prefs
 *   PUT  /api/providers/prefs    body: ProviderPrefs
 *   GET  /api/runtime/events     → Server-Sent Events stream of RuntimeEvents
 *   POST /api/runtime/tasks      body: { projectId, agentId, prompt }
 *   GET  /api/runtime/usage      → usage ledger
 *   POST /api/runtime/plan       body: { goal } → Chief of Staff's proposed workforce
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { PROVIDERS } from '../../src/core/providers';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, sendError, sendJson } from '../http';
import { readWorkforceFiles } from '../workforceFiles';
import { createAdapters } from './adapters';
import { detectProviders, Exec, realExec } from './detect';
import { Ledger } from './ledger';
import { readPrefs, writePrefs } from './prefs';
import { Router } from './router';
import { ConductorService, TaskInput } from './service';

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
    async configureServer(server) {
      if (process.env.VITEST) return; // tests construct these pieces directly
      const root = server.config.root;
      const c = createConductor(root);
      const ledger = await Ledger.open(root);
      const installed = (await detectProviders()).filter((s) => s.installed).map((s) => s.id);
      const service = new ConductorService(root, new Router(createAdapters(installed), ledger, () => readPrefs(root)));

      // Tell browsers when workforce files change, so the map updates without a page reload.
      let debounce: ReturnType<typeof setTimeout> | undefined;
      try {
        fs.watch(path.join(root, 'workforce'), { recursive: true }, () => {
          clearTimeout(debounce);
          debounce = setTimeout(() => service.broadcast({ type: 'workforce-changed', at: Date.now() }), 150);
        });
      } catch {
        /* recursive watch unsupported: users can refresh manually */
      }

      server.middlewares.use('/api/workforce', (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method === 'GET' && (req.url === '/' || req.url === '')) return sendJson(res, 200, readWorkforceFiles(root));
        next();
      });

      server.middlewares.use('/api/providers', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          if (req.method === 'GET' && (req.url === '/' || req.url === '')) return sendJson(res, 200, await c.getProviders());
          if (req.method === 'PUT' && req.url === '/prefs') return sendJson(res, 200, await c.setPrefs(await readJson(req)));
          next();
        } catch (e) {
          sendError(res, e);
        }
      });

      server.middlewares.use('/api/runtime', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          if (req.method === 'GET' && req.url === '/events') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
            res.write(': connected\n\n');
            const off = service.subscribe((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
            const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
            req.on('close', () => {
              off();
              clearInterval(ping);
            });
            return;
          }
          if (req.method === 'POST' && req.url === '/tasks') {
            await service.start((await readJson(req)) as TaskInput);
            return sendJson(res, 202, { accepted: true });
          }
          if (req.method === 'GET' && req.url === '/usage') return sendJson(res, 200, ledger.snapshot());
          if (req.method === 'POST' && req.url === '/plan') {
            const { goal } = (await readJson(req)) as { goal: string };
            return sendJson(res, 200, await service.plan(goal));
          }
          next();
        } catch (e) {
          sendError(res, e);
        }
      });
    },
  };
}
