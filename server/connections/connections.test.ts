import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hasAccess } from '../../src/core/connections';
import { Approvals, ApprovalRequest, Decision } from '../conductor/approvals';
import { allowedHost, sameOrigin } from '../guard';
import { buildRaw, bodyText } from './gmail';
import { ConnectionHub } from './hub';
import { MemoryStore } from './secrets';
import { chunks } from './telegram';

const hubs: ConnectionHub[] = [];
afterEach(() => hubs.splice(0).forEach((h) => h.stop()));

async function setup(write: 'ask' | 'allow' | 'off' = 'ask') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-conn-'));
  await fs.mkdir(path.join(root, 'workforce/connections'), { recursive: true });
  const approvals = new Approvals();
  const secrets = new MemoryStore();
  await secrets.set('echo.token', 's3cret');
  let hub!: ConnectionHub;
  const decide = async (id: string, d: Decision): Promise<ApprovalRequest> => {
    const r = approvals.decide(id, d);
    if (r.status === 'approved') approvals.setResult(r.id, await hub.runApproved(r));
    return approvals.get(id)!;
  };
  hub = new ConnectionHub({ root, secrets, approvals, decide, ask: async () => ({ ok: true, text: 'hi' }), log: () => {} });
  hubs.push(hub);
  await hub.save(
    {
      id: 'echo',
      name: 'Echo',
      kind: 'mcp',
      command: process.execPath,
      args: [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('server/connections/fixtures/echo-mcp.ts')],
      env: { ECHO_TOKEN: 'secret:token' },
      access: ['home/mailer'],
      permissions: { write },
    },
    {},
  );
  return { hub, approvals, root };
}

const mailer = { projectId: 'home', agentId: 'mailer' };
const other = { projectId: 'home', agentId: 'drafter' };

describe('connections', () => {
  it('matches access entries exactly or by project wildcard', () => {
    expect(hasAccess({ access: ['work/*'] }, { projectId: 'work', agentId: 'x' })).toBe(true);
    expect(hasAccess({ access: ['work/a'] }, { projectId: 'work', agentId: 'b' })).toBe(false);
    expect(hasAccess({ access: ['work/a'] }, { projectId: 'workshop', agentId: 'a' })).toBe(false);
  });

  it('only shows and runs tools for agents with access, with secrets kept server-side', async () => {
    const { hub } = await setup();
    expect(await hub.toolsFor(other)).toEqual([]);
    const tools = await hub.toolsFor(mailer);
    expect(tools.map((t) => t.name)).toEqual(['echo__lookup', 'echo__post']);
    expect(tools[1].description).toMatch(/approval/);
    const denied = await hub.call(other, 'echo__lookup', { q: 'x' });
    expect(denied.ok).toBe(false);
    const r = await hub.call(mailer, 'echo__lookup', { q: 'x' });
    expect(r).toMatchObject({ ok: true, message: 'lookup:{"q":"x"}:s3cret' });
    expect(hub.instructionsFor(mailer)).toMatch(/Echo.*echo__/);
    expect(hub.instructionsFor(other)).toBe('');
  }, 30_000);

  it('queues writes for approval and carries them out once approved', async () => {
    const { hub, approvals } = await setup('ask');
    const r = await hub.call(mailer, 'echo__post', { text: 'hello' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.approvalId).toBeTruthy();
    const req = approvals.get(r.approvalId!)!;
    expect(req.kind).toBe('action');
    approvals.decide(req.id, 'always');
    approvals.setResult(req.id, await hub.runApproved(approvals.get(req.id)!));
    expect(approvals.get(req.id)!.result).toBe('post:{"text":"hello"}:s3cret');
    // "Always" lets this agent use this tool without asking again.
    expect((await hub.call(mailer, 'echo__post', { text: 'again' })).ok).toBe(true);
  }, 30_000);

  it('hides and refuses writes when writing is off', async () => {
    const { hub } = await setup('off');
    expect((await hub.toolsFor(mailer)).map((t) => t.name)).toEqual(['echo__lookup']);
    expect((await hub.call(mailer, 'echo__post', { text: 'x' })).ok).toBe(false);
  }, 30_000);
});

describe('gmail messages', () => {
  it('strips line breaks from headers so agents cannot add recipients', () => {
    const raw = Buffer.from(buildRaw({ to: 'sam@example.com', subject: 'Hi\r\nBcc: evil@example.com', body: 'Hello' }), 'base64url').toString();
    expect(raw).not.toMatch(/^Bcc:/m);
    expect(raw).toMatch(/^Subject: Hi Bcc: evil@example.com$/m);
  });
  it('rejects things that are not email addresses', () => {
    expect(() => buildRaw({ to: 'not an address', subject: 's', body: 'b' })).toThrow(/not an email/);
  });
  it('reads plain text, falling back to HTML without tags', () => {
    const b64 = (s: string) => Buffer.from(s).toString('base64url');
    expect(bodyText({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: b64('<p>Hi <b>there</b></p>') } }] })).toBe('Hi there');
  });
});

describe('telegram', () => {
  it('delivers a message to every paired user', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-tg-'));
    const secrets = new MemoryStore();
    await secrets.set('phone.bot-token', '123:abc');
    const sent: unknown[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const method = String(url).split('/').pop();
      const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));
      if (method === 'getUpdates') {
        await new Promise((r) => init.signal?.addEventListener('abort', r));
        throw new Error('aborted');
      }
      if (method === 'sendMessage') sent.push(JSON.parse(String(init.body)));
      return ok(method === 'getMe' ? { username: 'my_bot' } : true);
    }) as typeof fetch;
    const approvals = new Approvals();
    const hub = new ConnectionHub({ root, secrets, approvals, fetch: fakeFetch, decide: async (id) => approvals.get(id)!, ask: async () => ({ ok: true, text: '' }), log: () => {} });
    hubs.push(hub);
    await hub.save({ id: 'phone', name: 'Phone', kind: 'telegram', allowFrom: [11, 22] });
    expect(await hub.deliver('phone', 'Morning briefing')).toMatch(/2 person/);
    expect(sent).toEqual([
      { chat_id: 11, text: 'Morning briefing' },
      { chat_id: 22, text: 'Morning briefing' },
    ]);
    await expect(hub.deliver('nope', 'x')).rejects.toThrow(/no connection/);
  });

  it('splits long replies under the message limit', () => {
    const parts = chunks('a'.repeat(9000));
    expect(parts.length).toBe(3);
    expect(parts.every((p) => p.length <= 4000)).toBe(true);
  });
});

describe('api guard', () => {
  it('accepts only local hosts and same-origin browser requests', () => {
    expect(allowedHost('localhost:5173', '')).toBe(true);
    expect(allowedHost('[::1]:5173', '')).toBe(true);
    expect(allowedHost('evil.com', '')).toBe(false);
    expect(allowedHost('mac-mini.local:5173', 'mac-mini.local')).toBe(true);
    expect(sameOrigin('http://localhost:5173', 'localhost:5173')).toBe(true);
    expect(sameOrigin('https://evil.com', 'localhost:5173')).toBe(false);
    expect(sameOrigin(undefined, 'localhost:5173')).toBe(true);
  });
});
