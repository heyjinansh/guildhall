/**
 * Gmail, through Google's official API, signed in with OAuth. Each Gmail
 * connection is its own account with its own refresh token in the Keychain,
 * so you can connect as many inboxes as you like and give each to different agents.
 *
 * When writing is off, Guildhall asks Google only for read-only access, so the
 * token itself cannot send mail.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Connection } from '../../src/core/connections';
import { GOOGLE_CLIENT_SECRET, secretName, SecretStore } from './secrets';
import { argStr, CallResult, ConnError, ConnStatus, ConnTool, Driver, DriverContext, str } from './types';

type GmailDef = Extract<Connection, { kind: 'gmail' }>;

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const scopesFor = (def: GmailDef) => [READ_SCOPE, ...(def.permissions.write === 'off' ? [] : [COMPOSE_SCOPE])];

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export async function readGoogleClient(secrets: SecretStore): Promise<GoogleClient | undefined> {
  const raw = await secrets.get(GOOGLE_CLIENT_SECRET);
  if (!raw) return undefined;
  try {
    const c = JSON.parse(raw);
    return c.clientId && c.clientSecret ? c : undefined;
  } catch {
    return undefined;
  }
}

/** Accepts the JSON file Google gives you ({"installed": {...}}) or a bare id and secret. */
export function parseGoogleClient(input: { json?: string; clientId?: string; clientSecret?: string }): GoogleClient {
  if (input.json?.trim()) {
    let j: Record<string, Record<string, string>>;
    try {
      j = JSON.parse(input.json);
    } catch {
      throw new ConnError('That is not valid JSON. Paste the whole file Google downloaded.');
    }
    const c = j.installed ?? j.web ?? (j as unknown as Record<string, string>);
    if (!c.client_id || !c.client_secret) throw new ConnError('The JSON has no client_id / client_secret.');
    return { clientId: c.client_id, clientSecret: c.client_secret };
  }
  if (!input.clientId?.trim() || !input.clientSecret?.trim()) throw new ConnError('Client ID and client secret are both needed.');
  return { clientId: input.clientId.trim(), clientSecret: input.clientSecret.trim() };
}

// ---------------------------------------------------------------- OAuth sign-in

interface Pending {
  connectionId: string;
  verifier: string;
  redirectUri: string;
  scopes: string[];
  expires: number;
}

/** Sign-in flows in progress, keyed by `state`. */
export class GoogleSignIn {
  private pending = new Map<string, Pending>();
  constructor(private secrets: SecretStore, private fetchFn: typeof fetch = fetch) {}

  async start(def: GmailDef, redirectUri: string): Promise<string> {
    const client = await readGoogleClient(this.secrets);
    if (!client) throw new ConnError('Set up Google sign-in first (Connections → Google sign-in).');
    const state = randomBytes(16).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    const scopes = scopesFor(def);
    this.pending.set(state, { connectionId: def.id, verifier, redirectUri, scopes, expires: Date.now() + 10 * 60_000 });
    const q = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'false',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(def.account ? { login_hint: def.account } : {}),
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }

  /** Finish sign-in; stores the refresh token and returns the account's address. */
  async finish(state: string, code: string): Promise<{ connectionId: string; account: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.expires < Date.now()) throw new ConnError('This sign-in link expired. Start again from Connections.');
    const client = await readGoogleClient(this.secrets);
    if (!client) throw new ConnError('Google sign-in is not set up.');
    const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: p.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: p.verifier,
      }),
    });
    const tok = (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string; error_description?: string; error?: string };
    if (!res.ok || !tok.access_token) throw new ConnError(`Google refused the sign-in: ${tok.error_description ?? tok.error ?? res.status}`);
    if (!tok.refresh_token) throw new ConnError('Google did not return a refresh token. Remove Guildhall at myaccount.google.com/permissions and sign in again.');
    const missing = p.scopes.filter((s) => !(tok.scope ?? '').split(' ').includes(s));
    if (missing.length) throw new ConnError(`Some permissions were not granted (${missing.map((m) => m.split('/').pop()).join(', ')}). Sign in again and tick every box.`);
    const prof = await this.fetchFn(`${API}/profile`, { headers: { authorization: `Bearer ${tok.access_token}` } });
    const account = ((await prof.json()) as { emailAddress?: string }).emailAddress ?? 'unknown';
    await this.secrets.set(secretName(p.connectionId, 'refresh-token'), tok.refresh_token);
    await this.secrets.set(secretName(p.connectionId, 'scopes'), p.scopes.join(' '));
    return { connectionId: p.connectionId, account };
  }
}

// ---------------------------------------------------------------- MIME helpers

const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const addresses = (s: string) =>
  clean(s)
    .split(/[,;]/)
    .map((a) => a.trim())
    .filter(Boolean);

export interface OutgoingEmail {
  to: string;
  cc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}

/** An RFC 2822 message, base64url-encoded as the Gmail API wants it. Header values are stripped of line breaks. */
export function buildRaw(m: OutgoingEmail): string {
  const to = addresses(m.to);
  if (!to.length) throw new ConnError('to is required');
  for (const a of [...to, ...addresses(m.cc ?? '')]) {
    if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$|<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>$/.test(a)) throw new ConnError(`not an email address: ${a}`);
  }
  const headers = [
    `To: ${to.join(', ')}`,
    ...(m.cc ? [`Cc: ${addresses(m.cc).join(', ')}`] : []),
    `Subject: ${encodeHeader(clean(m.subject))}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${clean(m.inReplyTo)}`, `References: ${clean(m.references || m.inReplyTo)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  const body = Buffer.from(m.body, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8').toString('base64url');
}

interface Part {
  mimeType?: string;
  body?: { data?: string };
  parts?: Part[];
  headers?: { name: string; value: string }[];
}

const decode = (d?: string) => (d ? Buffer.from(d, 'base64url').toString('utf8') : '');
const stripHtml = (h: string) =>
  h
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** The readable text of a message: text/plain if there is one, else the HTML with tags removed. */
export function bodyText(p: Part): string {
  const find = (x: Part, type: string): string | undefined => {
    if (x.mimeType === type && x.body?.data) return decode(x.body.data);
    for (const c of x.parts ?? []) {
      const r = find(c, type);
      if (r) return r;
    }
  };
  return find(p, 'text/plain') ?? stripHtml(find(p, 'text/html') ?? '');
}

const header = (p: Part, name: string) => p.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
const MAX_BODY = 20_000;

// ---------------------------------------------------------------- driver

export function gmailDriver(ctx: DriverContext<GmailDef>): Driver {
  const { def } = ctx;
  let access: { token: string; until: number } | undefined;

  async function token(): Promise<string> {
    if (access && access.until > Date.now() + 30_000) return access.token;
    const refresh = await ctx.secret('refresh-token');
    if (!refresh) throw new ConnError(`${def.name} is not signed in yet. The user needs to press "Sign in with Google" in Connections.`);
    const client = await readGoogleClient(ctx.secrets);
    if (!client) throw new ConnError('Google sign-in is not set up in Guildhall.');
    const res = await ctx.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: refresh, client_id: client.clientId, client_secret: client.clientSecret, grant_type: 'refresh_token' }),
    });
    const j = (await res.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!res.ok || !j.access_token) {
      if (j.error === 'invalid_grant') throw new ConnError(`${def.name}'s sign-in expired or was revoked. Sign in with Google again in Connections.`);
      throw new ConnError(`Google: ${j.error_description ?? j.error ?? res.status}`);
    }
    access = { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return access.token;
  }

  async function api<T>(pathAndQuery: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const res = await ctx.fetch(`${API}${pathAndQuery}`, {
      method: init?.method ?? 'GET',
      headers: { authorization: `Bearer ${await token()}`, ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    const j = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) throw new ConnError(`Gmail: ${j.error?.message ?? `HTTP ${res.status}`}`);
    return j;
  }

  const summary = (m: Part & { id: string; threadId: string; snippet?: string; labelIds?: string[] }) => ({
    id: m.id,
    threadId: m.threadId,
    from: header(m, 'From'),
    to: header(m, 'To'),
    subject: header(m, 'Subject'),
    date: header(m, 'Date'),
    unread: m.labelIds?.includes('UNREAD') ?? false,
    snippet: m.snippet ?? '',
  });

  type Msg = { id: string; threadId: string; snippet?: string; labelIds?: string[]; payload: Part };
  const full = (m: Msg) => {
    const text = bodyText(m.payload);
    return {
      ...summary({ ...m.payload, id: m.id, threadId: m.threadId, snippet: m.snippet, labelIds: m.labelIds }),
      cc: header(m.payload, 'Cc'),
      body: text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n…(truncated)` : text,
    };
  };

  /** Threading headers for a reply, from the message being answered. */
  async function replyHeaders(messageId: string) {
    const m = await api<Msg>(`/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To`);
    const id = header(m.payload, 'Message-ID');
    return {
      threadId: m.threadId,
      inReplyTo: id,
      references: [header(m.payload, 'References'), id].filter(Boolean).join(' '),
      subject: header(m.payload, 'Subject'),
      replyTo: header(m.payload, 'Reply-To') || header(m.payload, 'From'),
    };
  }

  async function compose(a: Record<string, unknown>) {
    const replyId = argStr(a, 'reply_to_message_id');
    const r = replyId ? await replyHeaders(replyId) : undefined;
    let subject = argStr(a, 'subject') || (r ? r.subject : '');
    if (r && subject && !/^re:/i.test(subject)) subject = `Re: ${subject}`;
    const raw = buildRaw({
      to: argStr(a, 'to') || r?.replyTo || '',
      cc: argStr(a, 'cc'),
      subject,
      body: argStr(a, 'body', true),
      inReplyTo: r?.inReplyTo,
      references: r?.references,
    });
    return { raw, ...(r ? { threadId: r.threadId } : {}) };
  }

  const who = def.account ?? def.name;
  const emailPreview = (a: Record<string, unknown>) =>
    [
      `From: ${who}`,
      `To: ${argStr(a, 'to') || '(the sender of the message being replied to)'}`,
      ...(a.cc ? [`Cc: ${argStr(a, 'cc')}`] : []),
      `Subject: ${argStr(a, 'subject') || '(reply)'}`,
      ...(a.reply_to_message_id ? [`In reply to message ${argStr(a, 'reply_to_message_id')}`] : []),
      '',
      argStr(a, 'body'),
    ].join('\n');

  const composeProps = {
    to: str('Recipients, comma-separated. Optional when replying (defaults to the sender).'),
    cc: str('Cc recipients, comma-separated'),
    subject: str('Subject (optional when replying)'),
    body: str('Plain-text body'),
    reply_to_message_id: str('Message id from search or read, to reply in that thread'),
  };

  const tools: ConnTool[] = [
    {
      name: 'search',
      effect: 'read',
      description: `Search ${who}'s mail with Gmail search syntax (e.g. "is:unread newer_than:1d", "from:sam subject:invoice"). Returns id, thread, from, subject, date, snippet.`,
      inputSchema: { type: 'object', properties: { query: str('Gmail search query (default: inbox)'), max: { type: 'number', description: 'Most results, 1-50 (default 10)' } } },
    },
    {
      name: 'read_message',
      effect: 'read',
      description: `Read one email from ${who} in full.`,
      inputSchema: { type: 'object', properties: { id: str('Message id from search') }, required: ['id'] },
    },
    {
      name: 'read_thread',
      effect: 'read',
      description: `Read a whole conversation from ${who}.`,
      inputSchema: { type: 'object', properties: { thread_id: str('Thread id from search') }, required: ['thread_id'] },
    },
    {
      name: 'create_draft',
      effect: 'write',
      description: `Save a draft in ${who}'s Gmail (not sent). Use reply_to_message_id to draft a reply in a thread.`,
      inputSchema: { type: 'object', properties: composeProps, required: ['body'] },
      summarize: (a) => `Save a draft in ${who}${a.to ? ` to ${argStr(a, 'to')}` : ''}: ${argStr(a, 'subject') || '(reply)'}`,
      preview: emailPreview,
    },
    {
      name: 'send_email',
      effect: 'write',
      description: `Send an email from ${who}. Use reply_to_message_id to reply in a thread.`,
      inputSchema: { type: 'object', properties: composeProps, required: ['body'] },
      summarize: (a) => `Send email from ${who}${a.to ? ` to ${argStr(a, 'to')}` : ' (reply)'}: ${argStr(a, 'subject') || '(reply)'}`,
      preview: emailPreview,
    },
  ];

  return {
    async tools() {
      // Without compose permission the token can't write, so don't offer it.
      return def.permissions.write === 'off' ? tools.filter((t) => t.effect === 'read') : tools;
    },
    async call(tool, a): Promise<CallResult> {
      switch (tool) {
        case 'search': {
          const max = Math.min(Math.max(Number(a.max) || 10, 1), 50);
          const q = new URLSearchParams({ maxResults: String(max), q: argStr(a, 'query') || 'in:inbox' });
          const list = await api<{ messages?: { id: string }[] }>(`/messages?${q}`);
          const msgs = await Promise.all(
            (list.messages ?? []).map((m) =>
              api<Msg>(`/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`),
            ),
          );
          return { message: `${msgs.length} message(s) in ${who}`, data: msgs.map((m) => summary({ ...m.payload, id: m.id, threadId: m.threadId, snippet: m.snippet, labelIds: m.labelIds })) };
        }
        case 'read_message': {
          const m = await api<Msg>(`/messages/${encodeURIComponent(argStr(a, 'id', true))}?format=full`);
          return { message: `Email in ${who}`, data: full(m) };
        }
        case 'read_thread': {
          const t = await api<{ messages: Msg[] }>(`/threads/${encodeURIComponent(argStr(a, 'thread_id', true))}?format=full`);
          return { message: `${t.messages.length} message(s) in the thread`, data: t.messages.map(full) };
        }
        case 'create_draft': {
          const message = await compose(a);
          const d = await api<{ id: string }>(`/drafts`, { method: 'POST', body: { message } });
          return { message: `Draft saved in ${who} (draft ${d.id}). It has not been sent.` };
        }
        case 'send_email': {
          const m = await api<{ id: string }>(`/messages/send`, { method: 'POST', body: await compose(a) });
          return { message: `Sent from ${who} (message ${m.id}).` };
        }
      }
      throw new ConnError(`unknown Gmail tool ${tool}`);
    },
    async status(): Promise<ConnStatus> {
      if (!(await readGoogleClient(ctx.secrets))) return { ok: false, message: 'Set up Google sign-in first.', needsSignIn: true };
      if (!(await ctx.secret('refresh-token'))) return { ok: false, message: 'Not signed in yet.', needsSignIn: true };
      const granted = ((await ctx.secret('scopes')) ?? '').split(' ');
      if (scopesFor(def).some((s) => !granted.includes(s))) {
        return { ok: false, message: 'Writing was turned on after you signed in. Sign in again to allow drafts and sending.', needsSignIn: true };
      }
      try {
        const p = await api<{ emailAddress: string; messagesTotal: number }>('/profile');
        return { ok: true, message: `Signed in as ${p.emailAddress}` };
      } catch (e) {
        return { ok: false, message: (e as Error).message, needsSignIn: /sign in/i.test((e as Error).message) };
      }
    },
  };
}
