/**
 * A Telegram bot as a connection. Message it from your phone and the agent set
 * as its inbox answers. Guildhall also sends approval requests there, with
 * buttons, so agents can act while you're away and you stay in control.
 *
 * Only users in `allowFrom` are listened to. Anyone else who finds the bot gets
 * "this bot is private" and you get a pairing request in the approvals inbox.
 *
 * Uses long polling (no public URL or webhook needed), so it works from a Mac
 * at home behind a router.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentRef, Connection } from '../../src/core/connections';
import { parseAgentKey } from '../../src/core/connections';
import { argStr, CallResult, ConnError, ConnStatus, ConnTool, Driver, DriverContext, str } from './types';

type TelegramDef = Extract<Connection, { kind: 'telegram' }>;

export interface TelegramUser {
  id: number;
  name: string;
  username?: string;
}

export interface ApprovalNotice {
  id: string;
  kind: string;
  summary: string;
  details?: string;
  reason?: string;
  projectId: string;
  agentId: string;
}

/** What the bot needs from the rest of Guildhall. */
export interface TelegramHooks {
  /** Run a task on an agent and wait for its answer (waits if the agent is busy). */
  ask(agent: AgentRef, prompt: string): Promise<{ ok: boolean; text: string }>;
  /** Someone not on the allow list messaged the bot. */
  requestPairing(connectionId: string, user: TelegramUser): void;
  /** Apply an approval decision made with the bot's buttons. Returns what happened. */
  decide(approvalId: string, decision: 'once' | 'always' | 'deny'): Promise<string>;
}

export interface TelegramDriver extends Driver {
  notifyApproval(req: ApprovalNotice): Promise<void>;
  /** Send a message to everyone paired with this bot. Returns how many people got it. */
  sendToPaired(text: string): Promise<number>;
}

const LIMIT = 4000;
const HISTORY = 12;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function chunks(text: string, size = LIMIT): string[] {
  const out: string[] = [];
  let rest = text.trim() || '(empty reply)';
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
}

interface Update {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type: string }; from?: { id: number; first_name?: string; last_name?: string; username?: string; is_bot?: boolean }; text?: string };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number }; text?: string } };
}

export function telegramDriver(ctx: DriverContext<TelegramDef> & { dataDir: string; hooks: TelegramHooks }): TelegramDriver {
  const { def, hooks } = ctx;
  let stopped = false;
  const abort = new AbortController();
  let state: ConnStatus = { ok: false, message: 'Starting…' };
  let bot: { username: string } | undefined;
  const queues = new Map<number, Promise<unknown>>();
  const historyFile = path.join(ctx.dataDir, `${def.id}.json`);
  let history: Record<string, { from: 'user' | 'agent'; text: string }[]> = {};

  async function tg<T>(method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const token = await ctx.secret('bot-token');
    if (!token) throw new ConnError('No bot token saved for this connection.');
    const res = await ctx.fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const j = (await res.json().catch(() => ({}))) as { ok: boolean; result: T; description?: string; error_code?: number };
    if (!j.ok) {
      const e = new ConnError(`Telegram: ${j.description ?? `HTTP ${res.status}`}`);
      (e as ConnError & { code?: number }).code = j.error_code ?? res.status;
      throw e;
    }
    return j.result;
  }

  const send = async (chatId: number, text: string, extra: Record<string, unknown> = {}) => {
    for (const part of chunks(text)) await tg('sendMessage', { chat_id: chatId, text: part, ...extra });
  };

  const inbox = def.inbox ? parseAgentKey(def.inbox) : null;
  const allowed = (id?: number) => id !== undefined && def.allowFrom.includes(id);

  async function loadHistory() {
    try {
      history = JSON.parse(await fs.readFile(historyFile, 'utf8'));
    } catch {
      history = {};
    }
  }
  async function saveHistory() {
    await fs.mkdir(ctx.dataDir, { recursive: true });
    await fs.writeFile(historyFile, JSON.stringify(history), { mode: 0o600 });
  }

  function promptFor(name: string, chat: number, text: string) {
    const past = (history[chat] ?? []).map((h) => `${h.from === 'user' ? name : 'You'}: ${h.text}`).join('\n\n');
    return [
      `${name} (your owner) is messaging you on Telegram. Your whole reply is sent back to them as a Telegram message: answer directly, in plain text, short and conversational.`,
      past ? `Recent conversation:\n\n${past}` : '',
      `New message from ${name}:\n\n${text}`,
    ]
      .filter(Boolean)
      .join('\n\n---\n\n');
  }

  async function onMessage(m: NonNullable<Update['message']>) {
    const from = m.from;
    if (!from || from.is_bot || !m.text) return;
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || String(from.id);
    if (!allowed(from.id)) {
      hooks.requestPairing(def.id, { id: from.id, name, username: from.username });
      await send(m.chat.id, `This bot is private. I've asked its owner to approve you (your Telegram id is ${from.id}).`);
      return;
    }
    const text = m.text.trim();
    if (text === '/start' || text === '/help') {
      await send(
        m.chat.id,
        inbox
          ? `Hi ${name}. Messages here go to ${inbox.agentId} in ${inbox.projectId}. Send /new to start a fresh conversation.\nApproval requests from your agents also arrive here.`
          : `Hi ${name}. This bot sends you approval requests from your agents. To chat with an agent here, choose one as this bot's inbox in Guildhall → Connections.`,
      );
      return;
    }
    if (text === '/new' || text === '/reset') {
      delete history[m.chat.id];
      await saveHistory();
      await send(m.chat.id, 'Started a fresh conversation.');
      return;
    }
    if (!inbox) {
      await send(m.chat.id, 'No agent answers this bot yet. Choose one as its inbox in Guildhall → Connections.');
      return;
    }
    // One message at a time per chat, in order.
    const prev = queues.get(m.chat.id) ?? Promise.resolve();
    const next = prev.then(async () => {
      const typing = setInterval(() => void tg('sendChatAction', { chat_id: m.chat.id, action: 'typing' }).catch(() => {}), 4500);
      void tg('sendChatAction', { chat_id: m.chat.id, action: 'typing' }).catch(() => {});
      try {
        const r = await hooks.ask(inbox, promptFor(name, m.chat.id, text));
        await send(m.chat.id, r.ok ? r.text : `⚠️ ${r.text}`);
        if (r.ok) {
          const h = [...(history[m.chat.id] ?? []), { from: 'user' as const, text }, { from: 'agent' as const, text: r.text.slice(0, 2000) }];
          history[m.chat.id] = h.slice(-HISTORY);
          await saveHistory();
        }
      } finally {
        clearInterval(typing);
      }
    });
    queues.set(m.chat.id, next.catch((e) => ctx.log(`telegram ${def.id}: ${(e as Error).message}`)));
  }

  async function onCallback(q: NonNullable<Update['callback_query']>) {
    const m = q.data?.match(/^ap:([\w-]+):(once|always|deny)$/);
    if (!m || !allowed(q.from.id)) {
      await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Not allowed' }).catch(() => {});
      return;
    }
    let outcome: string;
    try {
      outcome = await hooks.decide(m[1], m[2] as 'once' | 'always' | 'deny');
    } catch (e) {
      outcome = (e as Error).message;
    }
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: outcome.slice(0, 190) }).catch(() => {});
    if (q.message) {
      await tg('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: `${q.message.text ?? ''}\n\n→ ${outcome}`.slice(0, LIMIT) }).catch(() => {});
    }
  }

  async function poll() {
    let offset = 0;
    await loadHistory();
    while (!stopped) {
      try {
        if (!bot) {
          bot = await tg<{ username: string }>('getMe');
          // Polling and webhooks can't both be on.
          await tg('deleteWebhook', {}).catch(() => {});
        }
        state = {
          ok: true,
          message: `@${bot.username} · ${def.allowFrom.length ? `${def.allowFrom.length} approved user(s)` : 'message the bot to pair your phone'}${inbox ? ` · answered by ${def.inbox}` : ' · no inbox agent'}`,
        };
        const updates = await tg<Update[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, abort.signal);
        for (const u of updates) {
          offset = u.update_id + 1;
          const work = u.message ? onMessage(u.message) : u.callback_query ? onCallback(u.callback_query) : undefined;
          work?.catch((e) => ctx.log(`telegram ${def.id}: ${(e as Error).message}`));
        }
      } catch (e) {
        if (stopped) return;
        const code = (e as { code?: number }).code;
        if (code === 401 || code === 404) {
          state = { ok: false, message: 'Telegram rejected the bot token. Check it with @BotFather and save it again.' };
          return;
        }
        state = { ok: false, message: code === 409 ? 'Another program is reading this bot’s messages. Stop it, or make a separate bot for Guildhall.' : (e as Error).message };
        await sleep(code === 409 ? 15_000 : 5_000);
      }
    }
  }

  void (async () => {
    if (!(await ctx.secret('bot-token'))) {
      state = { ok: false, message: 'No bot token saved yet.' };
      return;
    }
    await poll();
  })();

  const tools: ConnTool[] = [
    {
      name: 'send_message',
      effect: 'write',
      description: `Send a Telegram message to the owner(s) of the ${def.name} bot, e.g. to report back or ask a question.`,
      inputSchema: { type: 'object', properties: { text: str('Plain-text message') }, required: ['text'] },
      summarize: (a) => `Telegram message via ${def.name}: ${argStr(a, 'text').slice(0, 80)}`,
      preview: (a) => argStr(a, 'text'),
    },
  ];

  async function sendToPaired(text: string) {
    if (!def.allowFrom.length) throw new ConnError('Nobody is paired with this bot yet, so there is no one to message.');
    for (const id of def.allowFrom) await send(id, text);
    return def.allowFrom.length;
  }

  return {
    async tools() {
      return tools;
    },
    async call(tool, a): Promise<CallResult> {
      if (tool !== 'send_message') throw new ConnError(`unknown Telegram tool ${tool}`);
      const n = await sendToPaired(argStr(a, 'text', true));
      return { message: `Sent on Telegram to ${n} person(s).` };
    },
    async status() {
      return state;
    },
    sendToPaired,
    async notifyApproval(r) {
      if (!def.notifyApprovals || !def.allowFrom.length || !state.ok) return;
      const label = r.kind === 'pair' ? '🤝 New person wants to use a bot' : r.kind === 'action' ? '✋ Approve this action?' : r.kind === 'read' ? '🔐 Vault access' : '🆕 New specialist';
      const text = [label, r.summary, r.details ? `\n${r.details.slice(0, 2500)}` : '', r.reason ? `\nWhy: ${r.reason}` : '', `\nAsked by ${r.agentId} in ${r.projectId}`]
        .filter(Boolean)
        .join('\n');
      const buttons =
        r.kind === 'action' || r.kind === 'read'
          ? [[{ text: 'Allow once', callback_data: `ap:${r.id}:once` }, { text: 'Always', callback_data: `ap:${r.id}:always` }, { text: 'Deny', callback_data: `ap:${r.id}:deny` }]]
          : [[{ text: 'Approve', callback_data: `ap:${r.id}:once` }, { text: 'Deny', callback_data: `ap:${r.id}:deny` }]];
      for (const id of def.allowFrom) await tg('sendMessage', { chat_id: id, text: text.slice(0, LIMIT), reply_markup: { inline_keyboard: buttons } }).catch(() => {});
    },
    stop() {
      stopped = true;
      abort.abort();
    },
  };
}
