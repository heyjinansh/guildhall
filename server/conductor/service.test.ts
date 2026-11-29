import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProviderPrefsSchema } from '../../src/core/providers';
import type { RuntimeEvent } from '../../src/runtime/types';
import { Ledger } from './ledger';
import { AdapterResult, ProviderAdapter, Router, TaskRequest } from './router';
import { ConductorService } from './service';
import { GuildDb } from '../data/db';

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-'));
  await fs.mkdir(path.join(root, 'workforce/specialists'), { recursive: true });
  await fs.mkdir(path.join(root, 'workforce/projects'), { recursive: true });
  await fs.writeFile(path.join(root, 'workforce/specialists/drafter.yaml'), 'id: drafter\nname: Drafter\nrole: Writes\nvoice: Warm\n');
  await fs.writeFile(
    path.join(root, 'workforce/projects/home.yaml'),
    'id: home\nname: Home\nspec: Keep in touch with family\ngeneralist: { name: Chief }\nteam: [{ template: drafter }]\n',
  );
  return root;
}

function adapter(id: 'claude-code' | 'codex', result: AdapterResult, seen: TaskRequest[] = []): ProviderAdapter {
  return {
    id,
    async run(task, onOutput) {
      seen.push(task);
      if (result.kind === 'ok') onOutput?.(result.output);
      return result;
    },
  };
}

describe('conductor service', () => {
  it('runs a task in the project vault and streams events', async () => {
    const root = await workspace();
    const seen: TaskRequest[] = [];
    const router = new Router(
      {
        'claude-code': adapter('claude-code', { kind: 'failed', message: 'usage limit reached, try again in 1 hour' }),
        codex: adapter('codex', { kind: 'ok', output: 'Dear Grandma…' }, seen),
      },
      new Ledger(),
      () => ProviderPrefsSchema.parse({ order: ['claude-code', 'codex'] }),
    );
    const svc = new ConductorService(root, router);
    const events: RuntimeEvent[] = [];
    svc.subscribe((e) => events.push(e));

    const { done } = await svc.start({ projectId: 'home', agentId: 'drafter', prompt: 'Thank-you note' });
    await done;

    const types = events.map((e) => (e.type === 'provider' ? `provider:${e.provider}:${e.change}` : e.type));
    expect(types).toEqual([
      'task', 'status',
      'provider:claude-code:using', 'status', 'provider:claude-code:limited',
      'provider:codex:using', 'status', 'output',
      'result', 'status',
    ]);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ ok: true, text: 'Dear Grandma…', provider: 'codex' });

    // Runs inside the project's vault, scoped by its AGENTS.md, with the agent's voice.
    expect(seen[0].cwd).toBe(path.join(root, '.guildhall/vaults/home'));
    expect(await fs.readFile(path.join(seen[0].cwd!, 'AGENTS.md'), 'utf8')).toMatch(/Keep in touch with family[\s\S]*/);
    expect(seen[0].instructions).toMatch(/Do not use or reveal information from any other project/);
    expect(seen[0].instructions).toMatch(/Voice: Warm/);
  });

  it('rejects unknown agents and concurrent tasks for the same agent', async () => {
    const root = await workspace();
    let release!: () => void;
    const slow: ProviderAdapter = { id: 'claude-code', run: () => new Promise((r) => (release = () => r({ kind: 'ok', output: '' }))) };
    const svc = new ConductorService(root, new Router({ 'claude-code': slow }, new Ledger(), () => ProviderPrefsSchema.parse({})));
    await expect(svc.start({ projectId: 'home', agentId: 'nobody', prompt: 'x' })).rejects.toThrow(/unknown agent/);
    const first = await svc.start({ projectId: 'home', agentId: 'drafter', prompt: 'x' });
    await expect(svc.start({ projectId: 'home', agentId: 'drafter', prompt: 'y' })).rejects.toThrow(/already working/);
    await new Promise((r) => setTimeout(r, 20));
    release();
    await first.done;
  });

  it('explains when no AI tool is available', async () => {
    const root = await workspace();
    const svc = new ConductorService(root, new Router({}, new Ledger(), () => ProviderPrefsSchema.parse({})));
    const events: RuntimeEvent[] = [];
    svc.subscribe((e) => events.push(e));
    await (await svc.start({ projectId: 'home', agentId: 'generalist', prompt: 'x' })).done;
    expect(events.find((e) => e.type === 'result')).toMatchObject({ ok: false, text: expect.stringMatching(/No AI tools are enabled and installed/) });
  });
});

describe('chief of staff', () => {
  it('plans through the router with both catalogs, outside any vault', async () => {
    const root = await workspace();
    const seen: TaskRequest[] = [];
    const reply = JSON.stringify({ project: { name: 'Paint the house' }, generalist: { name: 'House Lead' }, specialists: [{ source: 'existing', id: 'drafter' }] });
    const svc = new ConductorService(root, new Router({ codex: adapter('codex', { kind: 'ok', output: reply }, seen) }, new Ledger(), () => ProviderPrefsSchema.parse({})));
    const { plan, provider } = await svc.plan('paint my house');
    expect(provider).toBe('codex');
    expect(plan.specialists[0].id).toBe('drafter');
    expect(seen[0].prompt).toContain('paint my house');
    expect(seen[0].cwd).toBe(path.join(root, '.guildhall/chief-of-staff'));
  });

  it('reports a malformed plan', async () => {
    const root = await workspace();
    const svc = new ConductorService(root, new Router({ codex: adapter('codex', { kind: 'ok', output: 'no idea' }) }, new Ledger(), () => ProviderPrefsSchema.parse({})));
    await expect(svc.plan('paint my house')).rejects.toThrow(/did not return a plan/);
  });

  it('records each exchange in its thread and replays the conversation to the agent', async () => {
    const root = await workspace();
    const seen: TaskRequest[] = [];
    const replies = ['Hi! What should I write?', 'Done: a warm note.'];
    const a: ProviderAdapter = { id: 'claude-code', run: async (t) => (seen.push(t), { kind: 'ok', output: replies[seen.length - 1] }) };
    const svc = new ConductorService(root, new Router({ 'claude-code': a }, new Ledger(), () => ProviderPrefsSchema.parse({})));
    const db = new GuildDb(':memory:');
    svc.attachThreads(db);
    await (await svc.start({ projectId: 'home', agentId: 'drafter', prompt: 'Hello' })).done;
    await (await svc.start({ projectId: 'home', agentId: 'drafter', prompt: 'A thank-you note for Grandma' })).done;
    expect(db.thread('dm:home/drafter').map((m) => `${m.from}: ${m.text}`)).toEqual([
      'user: Hello',
      'home/drafter: Hi! What should I write?',
      'user: A thank-you note for Grandma',
      'home/drafter: Done: a warm note.',
    ]);
    // The second run sees the first exchange.
    expect(seen[1].prompt).toMatch(/Conversation so far:[\s\S]*Hello[\s\S]*What should I write\?[\s\S]*New message from You \(the user\):\s+A thank-you note/);
  });
});
