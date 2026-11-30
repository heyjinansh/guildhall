/**
 * Connections: outside accounts (Gmail inboxes, Google Drives, Yahoo / IMAP
 * mailboxes, Telegram bots, any MCP server)
 * that agents can use. One YAML file per connection in workforce/connections/.
 *
 * Security model:
 * - Credentials never reach an agent. Guildhall stores them (macOS Keychain)
 *   and makes every call on the agent's behalf.
 * - `access` lists exactly which agents may use a connection.
 * - `permissions.write` decides what happens when an agent wants to send or
 *   change something: `off` (never), `ask` (approvals inbox) or `allow`.
 */
import { z } from 'zod';

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids must be lowercase kebab-case');

/** `project/agent` or `project/*` (every agent in that project). */
export const AccessEntry = z.string().regex(/^[a-z0-9][a-z0-9-]*\/([a-z0-9][a-z0-9.-]*|\*)$/, 'use "project/agent" or "project/*"');

export const WritePolicy = z.enum(['off', 'ask', 'allow']);
export type WritePolicy = z.infer<typeof WritePolicy>;

const base = (defaultWrite: WritePolicy) => ({
  id: Id,
  name: z.string(),
  emoji: z.string().optional(),
  /** Which agents may use this connection. Nobody, until you add them. */
  access: z.array(AccessEntry).default([]),
  permissions: z.object({ write: WritePolicy.default(defaultWrite) }).default({}),
});

export const GmailConnection = z.object({
  ...base('ask'),
  kind: z.literal('gmail'),
  /** The signed-in address (filled in after you connect). */
  account: z.string().optional(),
});

export const GdriveConnection = z.object({
  ...base('ask'),
  kind: z.literal('gdrive'),
  /** The signed-in address (filled in after you connect). */
  account: z.string().optional(),
});

const Server = z.object({ host: z.string().min(1), port: z.number().int().min(1).max(65535) });
export type MailServer = z.infer<typeof Server>;

export const IMAP_PROVIDERS = ['gmail', 'yahoo', 'icloud', 'outlook', 'custom'] as const;
export type ImapProvider = (typeof IMAP_PROVIDERS)[number];

/** Server settings for the common providers, and where to make an app password. */
export const IMAP_PRESETS: Record<Exclude<ImapProvider, 'custom'>, { label: string; imap: MailServer; smtp: MailServer; appPasswordUrl: string }> = {
  gmail: {
    label: 'Gmail',
    imap: { host: 'imap.gmail.com', port: 993 },
    smtp: { host: 'smtp.gmail.com', port: 465 },
    appPasswordUrl: 'https://myaccount.google.com/apppasswords',
  },
  yahoo: {
    label: 'Yahoo Mail',
    imap: { host: 'imap.mail.yahoo.com', port: 993 },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465 },
    appPasswordUrl: 'https://login.yahoo.com/account/security',
  },
  icloud: {
    label: 'iCloud Mail',
    imap: { host: 'imap.mail.me.com', port: 993 },
    smtp: { host: 'smtp.mail.me.com', port: 587 },
    appPasswordUrl: 'https://account.apple.com/account/manage',
  },
  outlook: {
    label: 'Outlook / Hotmail',
    imap: { host: 'outlook.office365.com', port: 993 },
    smtp: { host: 'smtp.office365.com', port: 587 },
    appPasswordUrl: 'https://account.microsoft.com/security',
  },
};

/** Any mailbox reachable over IMAP (reading) and SMTP (sending), signed in with an app password. */
export const ImapConnection = z.object({
  ...base('ask'),
  kind: z.literal('imap'),
  provider: z.enum(IMAP_PROVIDERS).default('yahoo'),
  /** The mailbox address; also the sign-in user name. */
  email: z.string().email(),
  /** Only needed for `custom` (or to override a preset). */
  imap: Server.optional(),
  smtp: Server.optional(),
});
export type ImapConnection = z.infer<typeof ImapConnection>;

/** The IMAP and SMTP servers to use, or a sentence saying what is missing. */
export function imapServers(c: Pick<ImapConnection, 'provider' | 'imap' | 'smtp'>): { imap: MailServer; smtp: MailServer } | string {
  const preset = c.provider === 'custom' ? undefined : IMAP_PRESETS[c.provider];
  const imap = c.imap ?? preset?.imap;
  const smtp = c.smtp ?? preset?.smtp;
  if (!imap || !smtp) return 'A custom mailbox needs its IMAP and SMTP server (host and port).';
  return { imap, smtp };
}

export const TelegramConnection = z.object({
  ...base('allow'),
  kind: z.literal('telegram'),
  /** Telegram user ids allowed to talk to this bot. Others are asked to wait for your approval. */
  allowFrom: z.array(z.number().int()).default([]),
  /** The agent that answers messages sent to this bot, as "project/agent". */
  inbox: AccessEntry.optional(),
  /** Send approval requests here, with buttons, so you can approve from your phone. */
  notifyApprovals: z.boolean().default(true),
});

export const McpConnection = z.object({
  ...base('ask'),
  kind: z.literal('mcp'),
  command: z.string(),
  args: z.array(z.string()).default([]),
  /** Environment for the server. A value of "secret:NAME" is read from the Keychain. */
  env: z.record(z.string()).default({}),
  /** Tools that only read (anything else counts as a write). Tools marked read-only by the server count too. */
  readTools: z.array(z.string()).default([]),
});

/**
 * A view onto this Mac's Mail, Calendar and Contacts apps, which already hold
 * your Gmail, Yahoo, iCloud… accounts. Each view names exactly which accounts,
 * calendars and contact groups it covers, so different agents can get different
 * views (a "Work view", a "Family view") without signing in to anything again.
 */
export const MacConnection = z.object({
  ...base('ask'),
  kind: z.literal('mac'),
  /** Mail accounts, by the name Mail shows. Empty: no mail. */
  mail: z.object({ accounts: z.array(z.string()).default([]) }).default({}),
  /** Calendars, by name. Empty: no calendar. */
  calendars: z.array(z.string()).default([]),
  /** Contact groups, by name; `all` opens every contact. */
  contacts: z.object({ groups: z.array(z.string()).default([]), all: z.boolean().default(false) }).default({}),
});

export const ConnectionSchema = z.discriminatedUnion('kind', [GmailConnection, GdriveConnection, ImapConnection, TelegramConnection, McpConnection, MacConnection]);
export type Connection = z.infer<typeof ConnectionSchema>;
export type ConnectionKind = Connection['kind'];

export interface AgentRef {
  projectId: string;
  agentId: string;
}

export const agentKey = (a: AgentRef) => `${a.projectId}/${a.agentId}`;

export function parseAgentKey(s: string): AgentRef | null {
  const m = s.match(/^([^/]+)\/([^/]+)$/);
  return m ? { projectId: m[1], agentId: m[2] } : null;
}

/** Does this connection's access list include the agent? */
export function hasAccess(c: Pick<Connection, 'access'>, who: AgentRef): boolean {
  return c.access.some((e) => e === agentKey(who) || e === `${who.projectId}/*`);
}

/** Tool names agents see: `<connection>__<tool>`. */
export const TOOL_SEP = '__';
export const toolName = (connectionId: string, tool: string) => `${connectionId}${TOOL_SEP}${tool}`;
export function splitToolName(name: string): { connectionId: string; tool: string } | null {
  const i = name.indexOf(TOOL_SEP);
  return i > 0 ? { connectionId: name.slice(0, i), tool: name.slice(i + TOOL_SEP.length) } : null;
}

export const KIND_LABELS: Record<ConnectionKind, { label: string; emoji: string }> = {
  gmail: { label: 'Gmail', emoji: '✉️' },
  gdrive: { label: 'Google Drive', emoji: '📁' },
  imap: { label: 'Email (app password)', emoji: '📮' },
  telegram: { label: 'Telegram bot', emoji: '💬' },
  mac: { label: 'Mac Mail & Calendar', emoji: '🍎' },
  mcp: { label: 'Other (MCP server)', emoji: '🔌' },
};
