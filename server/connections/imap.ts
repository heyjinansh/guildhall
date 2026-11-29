/**
 * Any mailbox over IMAP (reading) and SMTP (sending): Yahoo Mail, iCloud,
 * Outlook, Fastmail, your own domain. Signs in with an app password kept in
 * Guildhall's secret store under `app-password`; agents never see it.
 *
 * The tools match Gmail's (search, read_message, create_draft, send_email) so
 * an "email assistant" works the same whichever inbox it is given.
 */
import { ImapFlow, type FetchMessageObject, type SearchObject } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import { IMAP_PRESETS, imapServers, type ImapConnection, type MailServer } from '../../src/core/connections';
import { safeHeaders, stripHtml, truncate } from './mail';
import { argStr, CallResult, ConnError, ConnStatus, ConnTool, Driver, DriverContext, str } from './types';

const CALL_TIMEOUT = 30_000;
const IDLE_CLOSE = 5 * 60_000;

// ---------------------------------------------------------------- queries

export interface ImapQuery {
  /** "INBOX", a folder path, or a special folder: sent, drafts, spam, trash, archive. */
  folder: string;
  search: SearchObject;
}

const DAY = 86_400_000;
const UNITS: Record<string, number> = { d: 1, w: 7, m: 30, y: 365 };

function daysAgo(n: number, now: Date) {
  const d = new Date(now.getTime() - n * DAY);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** "7", "7d", "2w" → days; "2026-11-01" → that date. */
function parseWhen(v: string, now: Date): Date | undefined {
  const rel = v.match(/^(\d+)([dwmy])?$/i);
  if (rel) return daysAgo(Number(rel[1]) * UNITS[(rel[2] ?? 'd').toLowerCase()], now);
  const abs = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (abs) return new Date(Number(abs[1]), Number(abs[2]) - 1, Number(abs[3]));
}

/**
 * Translate a simple, Gmail-like query into an IMAP SEARCH.
 * Understands: unread / read / starred (or is:…), from:, to:, cc:, subject:, body:,
 * since:7 / newer_than:7d / "since 7 days" / "last 7 days", before: / older_than:,
 * in:<folder>. Any other words are searched for in the whole message.
 */
export function parseQuery(q: string, now = new Date()): ImapQuery {
  let folder = 'INBOX';
  const s: SearchObject = {};
  const text: string[] = [];
  const rest = q.replace(/\b(?:since|last|past)\s+(\d+)\s+(day|week|month|year)s?\b/gi, (_, n, u) => `since:${n}${u[0]}`);
  for (const m of rest.matchAll(/(?:([a-z_]+):)?("([^"]*)"|\S+)/gi)) {
    const key = m[1]?.toLowerCase();
    const value = m[3] ?? m[2].replace(/^"|"$/g, '');
    const word = !key ? value.toLowerCase() : `${key}:${value.toLowerCase()}`;
    if (['unread', 'is:unread'].includes(word)) s.seen = false;
    else if (['read', 'is:read'].includes(word)) s.seen = true;
    else if (['starred', 'flagged', 'is:starred', 'is:flagged'].includes(word)) s.flagged = true;
    else if (key && ['from', 'to', 'cc', 'subject', 'body'].includes(key) && value) s[key as 'from'] = value;
    else if (key && ['since', 'after', 'newer_than', 'newer'].includes(key) && parseWhen(value, now)) s.since = parseWhen(value, now);
    else if (key && ['before', 'older_than', 'older'].includes(key) && parseWhen(value, now)) s.before = parseWhen(value, now);
    else if (key && ['in', 'folder', 'label'].includes(key) && value) folder = value.toLowerCase() === 'inbox' ? 'INBOX' : value;
    else text.push(m[0].replace(/"/g, ''));
  }
  if (text.length) s.text = text.join(' ');
  if (!Object.keys(s).length) s.all = true;
  return { folder, search: s };
}

/** Message ids are the IMAP UID, prefixed with the folder when it isn't the inbox ("Sent:42"). */
export const messageId = (folder: string, uid: number) => (folder === 'INBOX' ? String(uid) : `${folder}:${uid}`);
export function parseMessageId(id: string): { folder: string; uid: number } {
  const i = id.lastIndexOf(':');
  const folder = i > 0 ? id.slice(0, i) : 'INBOX';
  const uid = Number(i > 0 ? id.slice(i + 1) : id);
  if (!Number.isInteger(uid) || uid <= 0) throw new ConnError(`not a message id: ${id}. Use an id from search.`);
  return { folder, uid };
}

// ---------------------------------------------------------------- driver

const SPECIAL: Record<string, string> = { sent: '\\Sent', drafts: '\\Drafts', draft: '\\Drafts', spam: '\\Junk', junk: '\\Junk', trash: '\\Trash', archive: '\\Archive' };

const addr = (a?: AddressObject | AddressObject[]) => (Array.isArray(a) ? a.map((x) => x.text).join(', ') : (a?.text ?? ''));
const envAddr = (list?: { name?: string; address?: string }[]) => (list ?? []).map((a) => (a.name ? `${a.name} <${a.address}>` : (a.address ?? ''))).join(', ');

function withTimeout<T>(p: Promise<T>, what: string, onTimeout: () => void): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<never>((_, reject) => {
      t = setTimeout(() => {
        onTimeout();
        reject(new ConnError(`${what} took too long (over ${CALL_TIMEOUT / 1000}s). Try again.`));
      }, CALL_TIMEOUT);
    }),
  ]);
}

function friendly(e: unknown, def: ImapConnection): Error {
  if (e instanceof ConnError) return e;
  const err = e as { authenticationFailed?: boolean; responseText?: string; code?: string; message?: string; responseCode?: number };
  const provider = def.provider === 'custom' ? 'your mail provider' : IMAP_PRESETS[def.provider].label;
  if (err.authenticationFailed || err.code === 'EAUTH' || err.responseCode === 535) {
    return new ConnError(`${provider} refused the sign-in for ${def.email}. Make a new app password (your normal password won't work) and paste it in Connections.`);
  }
  if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT') return new ConnError(`Can't reach ${provider}'s mail server (${err.code}). Check the server settings and your connection.`);
  return new ConnError(`${provider}: ${err.responseText ?? err.message ?? String(e)}`);
}

export function imapDriver(ctx: DriverContext<ImapConnection>): Driver {
  const { def } = ctx;
  const who = def.email;
  let client: ImapFlow | undefined;
  let clientPass: string | undefined;
  let refused: { pass: string; error: Error } | undefined;
  let connecting: Promise<ImapFlow> | undefined;
  let idle: NodeJS.Timeout | undefined;

  function servers(): { imap: MailServer; smtp: MailServer } {
    const s = imapServers(def);
    if (typeof s === 'string') throw new ConnError(s);
    return s;
  }

  async function password() {
    const p = await ctx.secret('app-password');
    if (!p) throw new ConnError(`${def.name} has no app password yet. The user needs to paste one in Connections.`);
    return p;
  }

  function drop() {
    const c = client;
    client = undefined;
    connecting = undefined;
    c?.close();
  }

  /** One IMAP connection, opened on first use and closed after a few idle minutes. */
  async function imap(): Promise<ImapFlow> {
    clearTimeout(idle);
    idle = setTimeout(drop, IDLE_CLOSE);
    idle.unref?.();
    if (connecting) return connecting;
    connecting = (async () => {
      const pass = await password();
      if (client?.usable && clientPass === pass) return client;
      client?.close();
      client = undefined;
      // Don't retry a password the server already refused: mail providers lock out repeated bad sign-ins.
      if (refused?.pass === pass) throw refused.error;
      const { imap: server } = servers();
      const c = new ImapFlow({
        host: server.host,
        port: server.port,
        secure: server.port === 993,
        auth: { user: def.email, pass },
        logger: false,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 120_000,
      });
      c.on('error', (e: Error) => ctx.log(`${def.id}: ${e.message}`));
      c.on('close', () => {
        if (client === c) client = undefined;
      });
      try {
        await c.connect();
      } catch (e) {
        c.close();
        const error = friendly(e, def);
        if ((e as { authenticationFailed?: boolean }).authenticationFailed) refused = { pass, error };
        throw error;
      }
      client = c;
      clientPass = pass;
      refused = undefined;
      return c;
    })().finally(() => {
      connecting = undefined;
    });
    return connecting;
  }

  /** Run `fn` with `folder` open, under a time limit. */
  async function inFolder<T>(folder: string, what: string, fn: (c: ImapFlow, path: string) => Promise<T>): Promise<T> {
    const run = async () => {
      const c = await imap();
      const path = await resolveFolder(c, folder);
      const lock = await c.getMailboxLock(path, { readOnly: what !== 'append' });
      try {
        return await fn(c, path);
      } finally {
        lock.release();
      }
    };
    try {
      return await withTimeout(run(), `${def.name}: ${what}`, drop);
    } catch (e) {
      throw friendly(e, def);
    }
  }

  async function resolveFolder(c: ImapFlow, folder: string): Promise<string> {
    const use = SPECIAL[folder.toLowerCase()];
    if (folder === 'INBOX' || !use) return folder;
    const found = (await c.list()).find((m) => m.specialUse === use);
    if (!found) throw new ConnError(`${def.name} has no ${folder} folder.`);
    return found.path;
  }

  async function parse(source?: Buffer) {
    const p = await simpleParser(source ?? Buffer.alloc(0));
    const text = p.text?.trim() || (typeof p.html === 'string' ? stripHtml(p.html) : '');
    return { p, text };
  }

  const summary = async (folder: string, m: FetchMessageObject) => {
    const { text } = await parse(m.source);
    return {
      id: messageId(folder, m.uid),
      from: envAddr(m.envelope?.from),
      to: envAddr(m.envelope?.to),
      subject: m.envelope?.subject ?? '',
      date: m.envelope?.date ? new Date(m.envelope.date).toISOString() : '',
      unread: !m.flags?.has('\\Seen'),
      snippet: text.replace(/\s+/g, ' ').slice(0, 200),
    };
  };

  async function readOne(id: string) {
    const { folder, uid } = parseMessageId(id);
    return inFolder(folder, 'read', async (c) => {
      const m = await c.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true });
      if (!m || !m.source) throw new ConnError(`No message ${id} in ${def.name}. It may have been moved or deleted.`);
      const { p, text } = await parse(m.source);
      const refs = p.references ? (Array.isArray(p.references) ? p.references : [p.references]) : [];
      return {
        id,
        from: addr(p.from),
        to: addr(p.to),
        cc: addr(p.cc),
        replyTo: addr(p.replyTo),
        subject: p.subject ?? '',
        date: p.date?.toISOString() ?? '',
        unread: !m.flags?.has('\\Seen'),
        body: truncate(text),
        messageId: p.messageId ?? '',
        references: refs.join(' '),
        attachments: p.attachments.map((a) => a.filename ?? a.contentType),
      };
    });
  }

  /** The message as nodemailer wants it, with headers already made safe. */
  async function compose(a: Record<string, unknown>) {
    const replyId = argStr(a, 'reply_to_message_id');
    const r = replyId ? await readOne(replyId) : undefined;
    let subject = argStr(a, 'subject') || r?.subject || '';
    if (r && subject && !/^re:/i.test(subject)) subject = `Re: ${subject}`;
    const h = safeHeaders({
      to: argStr(a, 'to') || r?.replyTo || r?.from || '',
      cc: argStr(a, 'cc'),
      subject,
      body: argStr(a, 'body', true),
      inReplyTo: r?.messageId || undefined,
      references: r ? [r.references, r.messageId].filter(Boolean).join(' ') : undefined,
    });
    return {
      from: def.email,
      to: h.to,
      ...(h.cc.length ? { cc: h.cc } : {}),
      subject: h.subject,
      text: argStr(a, 'body', true),
      ...(h.inReplyTo ? { inReplyTo: h.inReplyTo, references: h.references } : {}),
    };
  }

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
    reply_to_message_id: str('Message id from search or read, to reply to that email'),
  };

  const tools: ConnTool[] = [
    {
      name: 'search',
      effect: 'read',
      description: `Search ${who}'s mail. Query words: unread, read, starred, from:sam, to:me, subject:invoice, body:word, since:7 (days, or newer_than:2w, or a date 2026-11-01), before:2026-11-01, in:sent / in:spam / in:FolderName; other words search the whole message. Empty means the newest mail in the inbox. Returns id, from, to, subject, date, unread, snippet, newest first.`,
      inputSchema: { type: 'object', properties: { query: str('e.g. "unread since:1" or "from:sam subject:invoice"'), max: { type: 'number', description: 'Most results, 1-50 (default 10)' } } },
    },
    {
      name: 'read_message',
      effect: 'read',
      description: `Read one email from ${who} in full (does not mark it as read).`,
      inputSchema: { type: 'object', properties: { id: str('Message id from search') }, required: ['id'] },
    },
    {
      name: 'create_draft',
      effect: 'write',
      description: `Save a draft in ${who}'s Drafts folder (not sent). Use reply_to_message_id to draft a reply.`,
      inputSchema: { type: 'object', properties: composeProps, required: ['body'] },
      summarize: (a) => `Save a draft in ${who}${a.to ? ` to ${argStr(a, 'to')}` : ''}: ${argStr(a, 'subject') || '(reply)'}`,
      preview: emailPreview,
    },
    {
      name: 'send_email',
      effect: 'write',
      description: `Send an email from ${who}. Use reply_to_message_id to reply to an email.`,
      inputSchema: { type: 'object', properties: composeProps, required: ['body'] },
      summarize: (a) => `Send email from ${who}${a.to ? ` to ${argStr(a, 'to')}` : ' (reply)'}: ${argStr(a, 'subject') || '(reply)'}`,
      preview: emailPreview,
    },
  ];

  return {
    async tools() {
      return tools;
    },
    async call(tool, a): Promise<CallResult> {
      switch (tool) {
        case 'search': {
          const max = Math.min(Math.max(Number(a.max) || 10, 1), 50);
          const { folder, search } = parseQuery(argStr(a, 'query'));
          const data = await inFolder(folder, 'search', async (c) => {
            const uids = (await c.search(search, { uid: true })) || [];
            const newest = [...uids].sort((x, y) => y - x).slice(0, max);
            if (!newest.length) return [];
            const out = [];
            // The first few KB is enough for the snippet; full messages are read with read_message.
            for await (const m of c.fetch(newest.join(','), { uid: true, envelope: true, flags: true, source: { start: 0, maxLength: 16_384 } }, { uid: true })) {
              out.push(await summary(folder, m));
            }
            return out.sort((x, y) => parseMessageId(y.id).uid - parseMessageId(x.id).uid);
          });
          return { message: `${data.length} message(s) in ${who}${folder === 'INBOX' ? '' : ` (${folder})`}`, data };
        }
        case 'read_message': {
          const { messageId: _m, references: _r, ...data } = await readOne(argStr(a, 'id', true));
          return { message: `Email in ${who}`, data };
        }
        case 'create_draft': {
          const mail = await compose(a);
          const raw = await new MailComposer(mail).compile().build();
          await inFolder('drafts', 'append', (c, path) => c.append(path, raw, ['\\Draft', '\\Seen']));
          return { message: `Draft saved in ${who}'s Drafts folder. It has not been sent.` };
        }
        case 'send_email': {
          const mail = await compose(a);
          const { smtp } = servers();
          const transport = nodemailer.createTransport({
            host: smtp.host,
            port: smtp.port,
            secure: smtp.port === 465,
            requireTLS: smtp.port !== 465,
            auth: { user: def.email, pass: await password() },
            connectionTimeout: 15_000,
            greetingTimeout: 15_000,
            socketTimeout: CALL_TIMEOUT,
          });
          try {
            const info = await withTimeout(transport.sendMail(mail), `${def.name}: send`, () => transport.close());
            return { message: `Sent from ${who} (${info.messageId}).` };
          } catch (e) {
            throw friendly(e, def);
          } finally {
            transport.close();
          }
        }
      }
      throw new ConnError(`unknown mail tool ${tool}`);
    },
    async status(): Promise<ConnStatus> {
      const s = imapServers(def);
      if (typeof s === 'string') return { ok: false, message: s };
      if (!(await ctx.secret('app-password'))) return { ok: false, message: 'Paste an app password (Edit) to connect.' };
      try {
        const st = await withTimeout(
          imap().then((c) => c.status('INBOX', { unseen: true })),
          `${def.name}: status`,
          drop,
        );
        const unseen = st ? (st.unseen ?? 0) : 0;
        return { ok: true, message: `Signed in as ${def.email} · ${unseen} unread in Inbox` };
      } catch (e) {
        return { ok: false, message: friendly(e, def).message };
      }
    },
    stop() {
      clearTimeout(idle);
      drop();
    },
  };
}
