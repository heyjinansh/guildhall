import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionSchema, hasAccess, imapServers } from '../../src/core/connections';
import { Approvals, ApprovalRequest, Decision } from '../conductor/approvals';
import { allowedHost, sameOrigin } from '../guard';
import { buildRaw, bodyText } from './gmail';
import { ConnectionHub } from './hub';
import { messageId, parseMessageId, parseQuery } from './imap';
import { safeHeaders } from './mail';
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
  return { hub, approvals, root, secrets };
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

describe('imap mail', () => {
  const now = new Date(2026, 10, 29, 15, 30);
  const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);

  it('translates simple queries into IMAP SEARCH', () => {
    expect(parseQuery('', now)).toEqual({ folder: 'INBOX', search: { all: true } });
    expect(parseQuery('unread', now).search).toEqual({ seen: false });
    expect(parseQuery('is:read is:starred', now).search).toEqual({ seen: true, flagged: true });
    expect(parseQuery('from:sam@example.com subject:"lunch plans"', now).search).toEqual({ from: 'sam@example.com', subject: 'lunch plans' });
    expect(parseQuery('unread since 7 days', now).search).toEqual({ seen: false, since: day(2026, 11, 22) });
    expect(parseQuery('newer_than:2w', now).search).toEqual({ since: day(2026, 11, 15) });
    expect(parseQuery('since:2026-11-01 before:2026-11-20', now).search).toEqual({ since: day(2026, 11, 1), before: day(2026, 11, 20) });
    expect(parseQuery('invoice overdue', now).search).toEqual({ text: 'invoice overdue' });
    expect(parseQuery('in:sent to:sam', now)).toEqual({ folder: 'sent', search: { to: 'sam' } });
    expect(parseQuery('in:Inbox', now).folder).toBe('INBOX');
  });

  it('keeps unknown operators as text instead of dropping them', () => {
    expect(parseQuery('has:attachment', now).search).toEqual({ text: 'has:attachment' });
    expect(parseQuery('since:soon', now).search).toEqual({ text: 'since:soon' });
  });

  it('round-trips message ids, with the folder when it is not the inbox', () => {
    expect(messageId('INBOX', 42)).toBe('42');
    expect(parseMessageId('42')).toEqual({ folder: 'INBOX', uid: 42 });
    expect(parseMessageId(messageId('Bulk Mail:Old', 7))).toEqual({ folder: 'Bulk Mail:Old', uid: 7 });
    expect(() => parseMessageId('abc')).toThrow(/not a message id/);
  });

  it('strips line breaks from every header and rejects non-addresses', () => {
    const h = safeHeaders({ to: 'sam@example.com', subject: 'Hi\r\nBcc: evil@example.com', body: 'b', inReplyTo: '<a@x>\r\nBcc: evil@example.com' });
    expect(h.subject).toBe('Hi Bcc: evil@example.com');
    expect(h.inReplyTo).not.toMatch(/[\r\n]/);
    expect(h.references).toBe(h.inReplyTo);
    expect(() => safeHeaders({ to: 'sam@example.com', cc: 'evil\r\nBcc: x@y.z', subject: 's', body: 'b' })).toThrow(/not an email/);
    expect(() => safeHeaders({ to: '', subject: 's', body: 'b' })).toThrow(/to is required/);
  });

  it('keeps the app password in the secret store, never in the YAML, and removes it with the connection', async () => {
    const { hub, root, secrets } = await setup();
    // A local port nothing listens on, so the status check fails fast without touching the network.
    const local = { host: '127.0.0.1', port: 1 };
    await hub.save(
      { id: 'yahoo', name: 'Yahoo', kind: 'imap', provider: 'custom', email: 'me@example.com', imap: local, smtp: local, access: ['home/mailer'] },
      { 'app-password': 'abcd efgh ijkl mnop' },
    );
    const yaml = await fs.readFile(path.join(root, 'workforce/connections/yahoo.yaml'), 'utf8');
    expect(yaml).not.toMatch(/abcd/);
    expect(await secrets.get('yahoo.app-password')).toBe('abcd efgh ijkl mnop');
    const s = (await hub.summaries()).connections.find((c) => c.id === 'yahoo')!;
    expect(s.secrets).toEqual({ 'app-password': true });
    expect(JSON.stringify(s)).not.toMatch(/abcd/);
    expect(s.status.ok).toBe(false);
    expect(hub.instructionsFor(mailer)).toMatch(/Yahoo \(me@example.com\).*yahoo__/);
    await hub.remove('yahoo');
    expect(await secrets.get('yahoo.app-password')).toBeUndefined();
  }, 30_000);

  it('fills server settings from the provider preset, and needs them for custom', () => {
    const yahoo = ConnectionSchema.parse({ id: 'yahoo', name: 'Yahoo', kind: 'imap', email: 'me@yahoo.com' });
    expect(yahoo.permissions.write).toBe('ask');
    expect(yahoo.kind === 'imap' && imapServers(yahoo)).toEqual({ imap: { host: 'imap.mail.yahoo.com', port: 993 }, smtp: { host: 'smtp.mail.yahoo.com', port: 465 } });
    expect(imapServers({ provider: 'custom' })).toMatch(/needs its IMAP and SMTP server/);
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
