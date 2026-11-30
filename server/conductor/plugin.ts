/**
 * The local conductor's HTTP API, mounted on the dev server.
 *
 *   GET  /api/providers          → providers, what's installed, and your prefs
 *   PUT  /api/providers/prefs    body: ProviderPrefs
 *   GET  /api/runtime/events     → Server-Sent Events stream of RuntimeEvents
 *   POST /api/runtime/tasks      body: { projectId, agentId, prompt }
 *   GET  /api/runtime/usage      → usage ledger
 *   POST /api/agent/<tool>       agents' Guildhall tools (called by the MCP server with a run token)
 *   GET  /api/approvals          → requests and standing grants
 *   POST /api/approvals/<id>     body: { decision: 'once' | 'always' | 'deny' }
 *   POST /api/runtime/plan       body: { goal } → Chief of Staff's proposed workforce
 *   GET  /api/connections        → connected accounts and their status (never secrets)
 *   POST /api/connections        body: { connection, secrets } → create or update
 *   DELETE /api/connections/<id>
 *   POST /api/connections/<id>/test
 *   GET  /api/connections/<id>/signin   → Google sign-in for a Gmail or Drive connection
 *   PUT  /api/connections/google-client body: { json } or { clientId, clientSecret }
 *   GET  /api/schedules          → schedules with next run and last result
 *   POST /api/schedules          body: Schedule → create or update
 *   DELETE /api/schedules/<id>
 *   POST /api/schedules/<id>/run → run now (202; the result arrives in the list)
 *   GET  /api/schedules/<id>/runs → recent runs and skips
 *   GET  /api/connections/mac/discover   → this Mac's Mail accounts, calendars, contact groups
 *   GET  /api/connections/mac/apps       → { mac, apps }: which Mac apps you've allowed ("yes"/"no"/unset)
 *   PUT  /api/connections/mac/apps       body: { Mail?: "yes"|"no"|null, … } → saves your answers
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { PROVIDERS } from '../../src/core/providers';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, sendError, sendJson } from '../http';
import { loadWorkforceFromDisk, readWorkforceFiles } from '../workforceFiles';
import { Scheduler } from './scheduler';
import { CLI_SPECS, cliAdapter, createAdapters } from './adapters';
import { isLimitMessage, isUnavailableMessage, parseResetTime } from './limits';
import { DEFAULT_COOLDOWN_MS } from './router';
import { PROVIDER_IDS, ProviderId } from '../../src/core/providers';
import { detectProviders, Exec, realExec } from './detect';
import { Ledger } from './ledger';
import { readPrefs, writePrefs } from './prefs';
import { Router } from './router';
import { ConductorService, TaskInput } from './service';
import { Actions, ActionError, Identity } from './actions';
import { Approvals, Decision } from './approvals';
import { HttpError } from '../http';
import { ConnectionHub, describeOutcome } from '../connections/hub';
import { defaultSecretStore } from '../connections/secrets';
import { ConnError } from '../connections/types';
import { GUILDHALL_TOOLS } from '../mcp/tools';
import { GuildDb } from '../data/db';
import { DATA_TOOL_NAMES, DATA_TOOLS, dataScope, runDataTool } from '../data/tools';
import { groupThread } from './service';
import { ChiefOfStaff, CHIEF_ID, CHIEF_TOOLS } from '../assistant/chief';
import type { ApprovalRequest } from './approvals';
import type { TaskOutcome } from './service';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;background:#111522;color:#e8ecf8;display:grid;place-items:center;height:100vh;margin:0"><div style="max-width:32rem;text-align:center"><h2>${title}</h2><p>${body}</p><p style="opacity:.6">You can close this tab and go back to Guildhall.</p></div><script>try{window.opener&&window.opener.postMessage('guildhall-signed-in','*')}catch(e){}</script>`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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
      let router: Router;
      const approvals = await Approvals.open(root);
      const baseUrl = () => server.resolvedUrls?.local[0]?.replace(/\/$/, '') ?? `http://localhost:${server.config.server.port ?? 5173}`;
      router = new Router(createAdapters(installed), ledger, () => readPrefs(root));
      // eslint-disable-next-line prefer-const
      let hub: ConnectionHub;
      const service = new ConductorService(
        root,
        router,
        Date.now,
        {
          command: process.execPath,
          args: [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'server/mcp/guildhall-mcp.ts')],
          url: baseUrl,
        },
        (who) => hub.instructionsFor(who),
      );
      const actions = new Actions({ root, approvals, startTask: (t) => service.start(t) });

      /** One place that applies a decision, whether it came from the browser or a Telegram button. */
      async function decideApproval(id: string, decision: Decision): Promise<ApprovalRequest> {
        const r = approvals.decide(id, decision);
        if (r.status === 'approved') {
          if (r.kind === 'new-specialist') await actions.applyApprovedSpecialist(r.payload as never, { projectId: r.projectId, agentId: r.agentId });
          if (r.kind === 'action' || r.kind === 'pair') approvals.setResult(r.id, await hub.runApproved(r));
        }
        return approvals.get(id) ?? r;
      }

      /** Run a task and wait for its answer; if the agent is busy, wait for it (up to 30 min). */
      async function ask(
        agent: { projectId: string; agentId: string },
        prompt: string,
        opts: { from?: string; thread?: string; record?: boolean } = {},
      ): Promise<TaskOutcome> {
        const deadline = Date.now() + 30 * 60_000;
        for (;;) {
          try {
            return await (await service.start({ ...agent, prompt, ...opts })).done;
          } catch (e) {
            if (e instanceof HttpError && e.status === 409 && Date.now() < deadline) {
              await sleep(10_000);
              continue;
            }
            return { ok: false, text: (e as Error).message };
          }
        }
      }

      // Conversations and shared project data.
      const db = GuildDb.open(root);
      service.attachThreads(db);
      db.onMessage((message) => service.broadcast({ type: 'thread-message', at: message.at, message }));
      server.httpServer?.on('close', () => db.close());
      // Approval requests also appear in the chats: the project's group chat and your main chat.
      approvals.onChange((r) => {
        if (r.status !== 'pending' || r.result) return;
        const from = r.projectId === '-' ? 'system' : `${r.projectId}/${r.agentId}`;
        const text = `${r.summary}${r.details ? `\n\n${r.details}` : ''}`;
        if (r.projectId !== '-') db.addMessage({ thread: groupThread(r.projectId), projectId: r.projectId, from, to: ['user'], kind: 'approval', text, approvalId: r.id });
        db.addMessage({ thread: 'hall', projectId: null, from, to: ['user'], kind: 'approval', text, approvalId: r.id });
      });

      hub = new ConnectionHub({ root, secrets: defaultSecretStore(root), approvals, ask, decide: decideApproval });
      hub.reload();
      const chief = new ChiefOfStaff({
        root, db, router, service, actions, hub, approvals,
        broadcast: (e) => service.broadcast(e),
        mcp: (who) => service.mcpFor(who),
        scheduler: { list: () => scheduler.list(), save: (input) => scheduler.save(input) },
      });
      const scheduler = new Scheduler({
        root,
        ask,
        deliver: (id, text) => hub.deliver(id, text),
        findAgent: (a) => loadWorkforceFromDisk(root).projects.find((p) => p.def.id === a.projectId)?.agents.find((x) => x.id === a.agentId)?.name,
        isDeliverable: (id) => hub.get(id)?.kind === 'telegram',
      });
      scheduler.start();
      server.httpServer?.on('close', () => {
        hub.stop();
        scheduler.stop();
      });
      approvals.onChange((r) =>
        service.broadcast({ type: 'approval', at: Date.now(), id: r.id, status: r.status, projectId: r.projectId, agentId: r.agentId, summary: r.summary }),
      );

      const tools: Record<string, (who: Identity, args: Record<string, unknown>) => unknown> = {
        describe_project: (who) => actions.describeProject(who),
        list_specialists: () => actions.listSpecialists(),
        hire_specialist: (who, a) => actions.hireSpecialist(who, a as never),
        propose_specialist: (who, a) => actions.proposeSpecialist(who, a as never),
        create_subproject: (who, a) => actions.createSubproject(who, a as never),
        delegate_task: (who, a) => actions.delegateTask(who, a as never),
        read_vault: (who, a) => actions.readVault(who, a as never),
      };

      server.middlewares.use('/api/agent', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          const who = service.identify(req.headers['x-guildhall-token'] as string | undefined);
          const isChief = who?.projectId === CHIEF_ID.projectId && who.agentId === CHIEF_ID.agentId;
          if (req.method === 'GET' && req.url === '/_tools') {
            if (!who) throw new HttpError(401, 'unknown or expired run token');
            if (isChief) return sendJson(res, 200, { tools: CHIEF_TOOLS });
            return sendJson(res, 200, { tools: [...GUILDHALL_TOOLS, ...DATA_TOOLS, ...(await hub.toolsFor(who))] });
          }
          if (req.method !== 'POST') return next();
          if (!who) throw new HttpError(401, 'unknown or expired run token');
          const name = (req.url ?? '').replace(/^\//, '');
          const args = ((await readJson(req)) ?? {}) as Record<string, unknown>;
          if (isChief) {
            const t = chief.tools[name];
            if (!t) throw new HttpError(404, 'unknown tool');
            return sendJson(res, 200, await t(args));
          }
          if (hub.owns(name)) return sendJson(res, 200, await hub.call(who, name, args));
          if (DATA_TOOL_NAMES.has(name)) return sendJson(res, 200, runDataTool(db, loadWorkforceFromDisk(root), who, name, args));
          const tool = tools[name];
          if (!tool) throw new HttpError(404, 'unknown tool');
          const result = await tool(who, args);
          return sendJson(res, 200, result);
        } catch (e) {
          if (e instanceof ActionError) return sendJson(res, 200, { ok: false, message: e.message });
          sendError(res, e);
        }
      });

      server.middlewares.use('/api/approvals', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          if (req.method === 'GET' && (req.url === '/' || req.url === '')) return sendJson(res, 200, approvals.list());
          const m = req.url?.match(/^\/([\w-]+)$/);
          if (req.method === 'POST' && m) {
            const { decision } = (await readJson(req)) as { decision: Decision };
            if (!['once', 'always', 'deny'].includes(decision)) throw new HttpError(400, 'decision must be once, always or deny');
            if (approvals.get(m[1])?.status !== 'pending') throw new HttpError(409, `request ${m[1]} was already decided`);
            const r = await decideApproval(m[1], decision);
            return sendJson(res, 200, { ...r, outcome: describeOutcome(r) });
          }
          next();
        } catch (e) {
          sendError(res, e);
        }
      });

      // Tell browsers when workforce files change, so the map updates without a page reload.
      let debounce: ReturnType<typeof setTimeout> | undefined;
      try {
        fs.watch(path.join(root, 'workforce'), { recursive: true }, () => {
          clearTimeout(debounce);
          debounce = setTimeout(() => {
            hub.reload();
            scheduler.reload();
            service.broadcast({ type: 'workforce-changed', at: Date.now() });
          }, 150);
        });
      } catch {
        /* recursive watch unsupported: users can refresh manually */
      }

      server.middlewares.use('/api/connections', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          const url = new URL(req.url ?? '/', 'http://x');
          const p = url.pathname;
          if (req.method === 'GET' && p === '/') return sendJson(res, 200, await hub.summaries());
          if (req.method === 'POST' && p === '/') {
            const body = (await readJson(req)) as { connection: unknown; secrets?: Record<string, string> };
            return sendJson(res, 200, await hub.save(body.connection, body.secrets));
          }
          if (req.method === 'GET' && p === '/mac/discover') return sendJson(res, 200, await hub.discoverMac());
          if (p === '/mac/apps' && req.method === 'GET') return sendJson(res, 200, { mac: process.platform === 'darwin', apps: hub.macApps.get() });
          if (p === '/mac/apps' && req.method === 'PUT') return sendJson(res, 200, { mac: process.platform === 'darwin', apps: hub.macApps.set(await readJson(req)) });
          if (req.method === 'PUT' && p === '/google-client') {
            await hub.setGoogleClient((await readJson(req)) as never);
            return sendJson(res, 200, { ok: true });
          }
          if (req.method === 'GET' && p === '/oauth/callback') {
            res.setHeader('content-type', 'text/html; charset=utf-8');
            const err = url.searchParams.get('error');
            if (err) return res.end(page('Sign-in cancelled', esc(err)));
            try {
              const r = await hub.google.finish(url.searchParams.get('state') ?? '', url.searchParams.get('code') ?? '');
              await hub.setAccount(r.connectionId, r.account);
              return res.end(page('Connected', `${esc(r.account)} is now connected to Guildhall.`));
            } catch (e) {
              return res.end(page('Sign-in failed', esc((e as Error).message)));
            }
          }
          const m = p.match(/^\/([a-z0-9-]+)(?:\/(test|signin))?$/);
          if (m && req.method === 'DELETE' && !m[2]) {
            await hub.remove(m[1]);
            return sendJson(res, 200, { ok: true });
          }
          if (m && req.method === 'POST' && m[2] === 'test') return sendJson(res, 200, await hub.test(m[1]));
          if (m && req.method === 'GET' && m[2] === 'signin') {
            const def = hub.get(m[1]);
            if (def?.kind !== 'gmail' && def?.kind !== 'gdrive') throw new HttpError(404, `${m[1]} is not a Google connection`);
            const location = await hub.google.start(def, `http://${req.headers.host}/api/connections/oauth/callback`);
            res.statusCode = 302;
            res.setHeader('location', location);
            return res.end();
          }
          next();
        } catch (e) {
          if (e instanceof ConnError) return sendError(res, new HttpError(400, e.message));
          sendError(res, e);
        }
      });

      // Conversations: list, read, and post as the user.
      server.middlewares.use('/api/threads', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          const url = new URL(req.url ?? '/', 'http://x');
          if (req.method === 'GET' && url.pathname === '/') return sendJson(res, 200, db.threads());
          const m = url.pathname.match(/^\/(.+)$/);
          if (!m) return next();
          const thread = decodeURIComponent(m[1]);
          if (req.method === 'GET') return sendJson(res, 200, db.thread(thread, Number(url.searchParams.get('limit')) || 200));
          if (req.method === 'POST') {
            const { text } = (await readJson(req)) as { text: string };
            if (!text?.trim()) throw new HttpError(400, 'message is empty');
            return sendJson(res, 202, await postAsUser(thread, text.trim()));
          }
          next();
        } catch (e) {
          sendError(res, e);
        }
      });

      /** You post in a chat: the Chief of Staff, a group chat (generalist, or whoever you @mention), or a direct chat. */
      async function postAsUser(thread: string, text: string) {
        if (thread === 'hall') return chief.post(text);
        const wf = loadWorkforceFromDisk(root);
        const group = thread.match(/^group:([a-z0-9-]+)$/);
        const dm = thread.match(/^dm:([a-z0-9-]+)\/([a-z0-9.-]+)$/);
        const project = wf.projects.find((p) => p.def.id === (group?.[1] ?? dm?.[1]));
        if (!project) throw new HttpError(404, `no conversation ${thread}`);
        let targets: string[];
        if (dm) {
          if (!project.agents.some((a) => a.id === dm[2])) throw new HttpError(404, `no agent ${dm[2]}`);
          targets = [dm[2]];
        } else {
          // @mentions pick who answers; otherwise the generalist does.
          const mentioned = [...text.matchAll(/@([a-z0-9][a-z0-9.-]*)/gi)].map((x) => x[1].toLowerCase());
          targets = project.agents.filter((a) => mentioned.includes(a.id) || mentioned.includes(a.name.toLowerCase().replace(/\s+/g, '-'))).map((a) => a.id);
          if (!targets.length) targets = ['generalist'];
        }
        db.addMessage({ thread, projectId: project.def.id, from: 'user', to: targets.map((a) => `${project.def.id}/${a}`), kind: 'message', text });
        for (const agentId of targets) {
          void ask({ projectId: project.def.id, agentId }, text, { thread, record: false });
        }
        return { accepted: true, to: targets };
      }

      // Shared project data, as tables.
      server.middlewares.use('/api/data', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          const url = new URL(req.url ?? '/', 'http://x');
          const m = url.pathname.match(/^\/([a-z0-9-]+)(?:\/tasks\/([\w-]+))?$/);
          if (!m) return next();
          const wf = loadWorkforceFromDisk(root);
          if (!wf.projects.some((p) => p.def.id === m[1])) throw new HttpError(404, `no project ${m[1]}`);
          const scope = dataScope(wf, m[1]).write;
          if (req.method === 'GET' && !m[2]) {
            return sendJson(res, 200, { tasks: db.tasks(scope, { includeDone: url.searchParams.get('done') === '1' }), contacts: db.contacts([m[1]]), notes: db.notes([m[1]]) });
          }
          if (req.method === 'POST' && m[2]) {
            const t = db.getTask(m[2]);
            if (!t || !scope.includes(t.projectId)) throw new HttpError(404, `no task ${m[2]}`);
            return sendJson(res, 200, db.updateTask(t.id, (await readJson(req)) as never));
          }
          if (req.method === 'POST' && !m[2]) {
            const b = (await readJson(req)) as { title: string; priority?: number; due?: string };
            if (!b.title?.trim()) throw new HttpError(400, 'title is required');
            return sendJson(res, 200, db.addTask({ projectId: m[1], title: b.title.trim(), priority: b.priority, due: b.due ?? null, owner: 'user', createdBy: 'user' }));
          }
          next();
        } catch (e) {
          sendError(res, e);
        }
      });

      server.middlewares.use('/api/schedules', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          const p = new URL(req.url ?? '/', 'http://x').pathname;
          if (req.method === 'GET' && p === '/') return sendJson(res, 200, scheduler.list());
          if (req.method === 'POST' && p === '/') return sendJson(res, 200, await scheduler.save(await readJson(req)));
          const m = p.match(/^\/([a-z0-9-]+)(?:\/(run|runs))?$/);
          if (m && req.method === 'DELETE' && !m[2]) {
            await scheduler.remove(m[1]);
            return sendJson(res, 200, { ok: true });
          }
          if (m && req.method === 'POST' && m[2] === 'run') {
            scheduler.runNow(m[1]).catch((e) => console.warn(`[guildhall] schedule ${m[1]}: ${(e as Error).message}`));
            return sendJson(res, 202, { started: true });
          }
          if (m && req.method === 'GET' && m[2] === 'runs') return sendJson(res, 200, scheduler.runs(m[1]));
          next();
        } catch (e) {
          sendError(res, e);
        }
      });

      server.middlewares.use('/api/workforce', (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method === 'GET' && (req.url === '/' || req.url === '')) return sendJson(res, 200, readWorkforceFiles(root));
        next();
      });

      server.middlewares.use('/api/providers', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          if (req.method === 'GET' && (req.url === '/' || req.url === '')) {
            const data = await c.getProviders();
            // Pick up tools installed (or removed) since the server started.
            router.setAdapters(createAdapters(data.providers.filter((p) => p.installed).map((p) => p.id)));
            const usage = ledger.snapshot().providers;
            return sendJson(res, 200, { ...data, usage });
          }
          const m = req.url?.match(/^\/([a-z-]+)\/(test|reset)$/);
          if (req.method === 'POST' && m && (PROVIDER_IDS as readonly string[]).includes(m[1])) {
            const id = m[1] as ProviderId;
            if (m[2] === 'reset') {
              ledger.reset(id);
              return sendJson(res, 200, { ok: true });
            }
            // Test: run a tiny prompt through this one tool and report exactly what happened.
            const cwd = path.join(root, '.guildhall', 'test');
            fs.mkdirSync(cwd, { recursive: true });
            const started = Date.now();
            const r = await cliAdapter(CLI_SPECS[id], { timeoutMs: 120_000 }).run({ prompt: 'Reply with exactly one word: ready', cwd });
            const ms = Date.now() - started;
            if (r.kind === 'ok') {
              ledger.record({ at: Date.now(), provider: id, outcome: 'ok', ms });
              return sendJson(res, 200, { ok: true, verdict: 'working', output: r.output.slice(0, 500), ms });
            }
            const verdict = isLimitMessage(r.message) ? 'limited' : isUnavailableMessage(r.message) ? 'unavailable' : 'error';
            if (verdict === 'limited') {
              const until = parseResetTime(r.message, Date.now()) ?? Date.now() + DEFAULT_COOLDOWN_MS;
              ledger.record({ at: Date.now(), provider: id, outcome: 'limited', ms }, { exhaustedUntil: until, message: r.message });
            } else {
              ledger.record({ at: Date.now(), provider: id, outcome: verdict, ms }, { message: r.message });
            }
            return sendJson(res, 200, { ok: false, verdict, message: r.message.slice(-1500), exitCode: r.exitCode ?? null, ms });
          }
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
