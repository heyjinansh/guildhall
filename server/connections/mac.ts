/**
 * Mac Mail, Calendar and Contacts, through the apps themselves (`osascript`,
 * JavaScript for Automation). The apps already hold your Gmail, Yahoo, iCloud…
 * accounts, so there is nothing to sign in to here: a connection is a *view*
 * that names which accounts, calendars and contact groups an agent may see.
 *
 * Safety:
 * - The script is a constant. Agent input goes to it as one JSON argument
 *   (`osascript -l JavaScript -e SCRIPT JSON`, via execFile, no shell), so no
 *   input is ever parsed as code.
 * - Every call is checked against the view here, before the script runs, and
 *   the script is only told the accounts/calendars/groups in the view.
 * - Calls time out and their output is capped.
 */
import { execFile } from 'node:child_process';
import type { z } from 'zod';
import type { MacConnection } from '../../src/core/connections';
import { expand, parseRule } from './recurrence';
import { argStr, CallResult, ConnError, ConnStatus, ConnTool, Driver, str } from './types';

export type MacDef = z.infer<typeof MacConnection>;
export type App = 'Mail' | 'Calendar' | 'Contacts';

// ---------------------------------------------------------------- runner

/** Runs the JXA script with one JSON argument; resolves to its stdout. */
export type OsaRunner = (script: string, input: object, opts: { timeoutMs: number }) => Promise<string>;

export class OsaTimeout extends Error {}

const MAX_OUTPUT = 4 * 1024 * 1024;

export function osascriptRunner(exec: typeof execFile = execFile, platform = process.platform): OsaRunner {
  return (script, input, { timeoutMs }) =>
    new Promise((resolve, reject) => {
      if (platform !== 'darwin') return reject(new ConnError('Mac Mail & Calendar only works when Guildhall runs on a Mac.'));
      // The JSON always starts with "{", so osascript never mistakes it for an option.
      exec('osascript', ['-l', 'JavaScript', '-e', script, JSON.stringify(input)], { timeout: timeoutMs, maxBuffer: MAX_OUTPUT, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
          if (e.killed || e.signal === 'SIGKILL') return reject(new OsaTimeout());
          if (/maxBuffer/i.test(e.message)) return reject(new ConnError('The answer was too large. Ask for fewer results.'));
          return reject(new Error(String(stderr || e.message).trim()));
        }
        resolve(String(stdout));
      });
    });
}

/**
 * The whole JXA program. It never contains agent input: requests arrive as
 * `argv[0]` (JSON) and results go back as JSON on stdout.
 */
export const SCRIPT = String.raw`
function run(argv) {
  var req = JSON.parse(argv[0]);
  try {
    if (!OPS.hasOwnProperty(req.op)) throw new Error('unknown op ' + req.op);
    return JSON.stringify({ ok: true, data: OPS[req.op](req) });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.message) || e), number: e && e.errorNumber });
  }
}
var OPS = {};
function iso(d) { return d ? d.toISOString() : null; }
function cap(s, n) { s = s || ''; return s.length > n ? s.slice(0, n) + '\n…(truncated)' : s; }
function where(conds) { return conds.length === 1 ? conds[0] : { _and: conds }; }
function inbox(acct) {
  var names = acct.mailboxes.name();
  for (var i = 0; i < names.length; i++) if (/^inbox$/i.test(names[i])) return acct.mailboxes[i];
  return null;
}

OPS.mailAccounts = function () {
  var Mail = Application('Mail');
  var names = Mail.accounts.name(), emails = Mail.accounts.emailAddresses(), on = Mail.accounts.enabled();
  return names.map(function (n, i) { return { name: n, emails: emails[i] || [], enabled: on[i] }; });
};
OPS.calendars = function () {
  var C = Application('Calendar');
  var names = C.calendars.name(), w = C.calendars.writable();
  return names.map(function (n, i) { return { name: n, writable: w[i] }; });
};
OPS.groups = function () { return Application('Contacts').groups.name(); };

OPS.searchMail = function (r) {
  var Mail = Application('Mail');
  var since = new Date(Date.now() - r.days * 86400000);
  var out = [];
  r.accounts.forEach(function (name) {
    var box = inbox(Mail.accounts.byName(name));
    if (!box) return;
    var conds = [{ dateReceived: { _greaterThan: since } }];
    if (r.unread) conds.push({ readStatus: false });
    if (r.from) conds.push({ sender: { _contains: r.from } });
    r.words.forEach(function (w) { conds.push({ subject: { _contains: w } }); });
    var m = box.messages.whose(where(conds));
    var ids = m.id(), subj = m.subject(), from = m.sender(), date = m.dateReceived(), read = m.readStatus();
    var boxName = box.name();
    for (var i = 0; i < ids.length; i++) {
      out.push({ account: name, mailbox: boxName, id: ids[i], subject: subj[i], from: from[i], date: iso(date[i]), unread: !read[i] });
    }
  });
  out.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
  return out.slice(0, r.max);
};

OPS.readMail = function (r) {
  var Mail = Application('Mail');
  var found = Mail.accounts.byName(r.account).mailboxes.byName(r.mailbox).messages.whose({ id: r.id })();
  if (!found.length) throw new Error('That message is no longer in ' + r.mailbox + '.');
  var m = found[0];
  function people(list) { return list.map(function (x) { var n = x.name(); return n ? n + ' <' + x.address() + '>' : x.address(); }); }
  return {
    account: r.account, mailbox: r.mailbox, id: r.id,
    from: m.sender(), replyTo: m.replyTo(), to: people(m.toRecipients()), cc: people(m.ccRecipients()),
    subject: m.subject(), date: iso(m.dateReceived()), unread: !m.readStatus(),
    body: cap(m.content(), r.cap)
  };
};

OPS.compose = function (r) {
  var Mail = Application('Mail');
  var acct = Mail.accounts.byName(r.account);
  var emails = acct.emailAddresses();
  var from = r.from || emails[0];
  if (!from || emails.indexOf(from) < 0) throw new Error((r.from || 'This account') + ' is not an address of ' + r.account + '. Its addresses: ' + emails.join(', '));
  var full = String(acct.fullName() || '').replace(/[<>"\r\n]/g, '').trim();
  var msg = Mail.OutgoingMessage({ subject: r.subject, content: r.body, visible: false, sender: full ? full + ' <' + from + '>' : from });
  Mail.outgoingMessages.push(msg);
  r.to.forEach(function (a) { msg.toRecipients.push(Mail.ToRecipient({ address: a })); });
  r.cc.forEach(function (a) { msg.ccRecipients.push(Mail.CcRecipient({ address: a })); });
  if (r.send) { msg.send(); return { sent: true, from: from }; }
  msg.save();
  return { sent: false, from: from };
};

OPS.listEvents = function (r) {
  var C = Application('Calendar');
  var from = new Date(r.from), to = new Date(r.to), out = [], seen = {};
  function grab(name, spec) {
    var uid = spec.uid(), title = spec.summary(), st = spec.startDate(), en = spec.endDate(), loc = spec.location(),
        all = spec.alldayEvent(), rec = spec.recurrence(), ex = spec.excludedDates(), notes = spec.description();
    for (var i = 0; i < uid.length; i++) {
      if (seen[uid[i] + '|' + name]) continue;
      seen[uid[i] + '|' + name] = 1;
      out.push({ calendar: name, uid: uid[i], title: title[i], start: iso(st[i]), end: iso(en[i]), location: loc[i] || '', allDay: all[i],
        recurrence: rec[i] || '', excluded: (ex[i] || []).map(iso), notes: cap(notes[i], 1000) });
    }
  }
  r.calendars.forEach(function (name) {
    C.calendars.whose({ name: name })().forEach(function (cal) {
      grab(name, cal.events.whose({ _and: [{ startDate: { _lessThan: to } }, { endDate: { _greaterThan: from } }] }));
      grab(name, cal.events.whose({ _and: [{ startDate: { _lessThan: from } }, { recurrence: { _contains: 'FREQ' } }] }));
    });
  });
  return out;
};

OPS.createEvent = function (r) {
  var C = Application('Calendar');
  var cal = C.calendars.whose({ name: r.calendar })()[0];
  if (!cal) throw new Error('No calendar called ' + r.calendar + '.');
  if (!cal.writable()) throw new Error(r.calendar + ' is read-only.');
  var props = { summary: r.title, startDate: new Date(r.start), endDate: new Date(r.end), alldayEvent: !!r.allDay };
  if (r.location) props.location = r.location;
  if (r.notes) props.description = r.notes;
  var ev = C.Event(props);
  cal.events.push(ev);
  return { uid: ev.uid() };
};

OPS.findContacts = function (r) {
  var Ct = Application('Contacts');
  var cond = r.query ? { _or: [{ name: { _contains: r.query } }, { organization: { _contains: r.query } }] } : null;
  var sources = r.all ? [Ct.people] : r.groups.map(function (g) { return Ct.groups.byName(g).people; });
  var out = [], seen = {};
  sources.forEach(function (src) {
    var people = cond ? src.whose(cond)() : src();
    for (var i = 0; i < people.length && out.length < r.max; i++) {
      var p = people[i], id = p.id();
      if (seen[id]) continue;
      seen[id] = 1;
      out.push({
        name: p.name(), organization: p.organization() || '',
        emails: p.emails().map(function (e) { return { label: e.label(), value: e.value() }; }),
        phones: p.phones().map(function (e) { return { label: e.label(), value: e.value() }; })
      });
    }
  });
  return out;
};
`;

const OP_APP: Record<string, App> = {
  mailAccounts: 'Mail',
  searchMail: 'Mail',
  readMail: 'Mail',
  compose: 'Mail',
  calendars: 'Calendar',
  listEvents: 'Calendar',
  createEvent: 'Calendar',
  groups: 'Contacts',
  findContacts: 'Contacts',
};

export const permissionHelp = (app: App) =>
  `macOS has not let Guildhall control ${app}. Open System Settings → Privacy & Security → Automation, find the app Guildhall runs in (Terminal, iTerm, or node), and switch on ${app}. Then press Test.`;

/** Plain-language errors for what osascript reports. */
export function explain(app: App, message: string, number?: number): ConnError {
  if (number === -1743 || /-1743|not authori[sz]ed to send apple events/i.test(message)) return new ConnError(permissionHelp(app));
  if (number === -1712 || /-1712|timed out/i.test(message)) return new ConnError(`${app} took too long to answer. Try a smaller date range or fewer results.`);
  if (number === -1728 || /-1728|can.t get/i.test(message)) return new ConnError(`${app} couldn't find that (${message.replace(/^.*execution error:\s*/i, '')}). It may have been renamed or removed.`);
  return new ConnError(`${app}: ${message.replace(/^.*execution error:\s*(Error:\s*)*/i, '')}`);
}

const TIMEOUTS: Record<App, number> = { Mail: 45_000, Calendar: 60_000, Contacts: 30_000 };

/**
 * Wraps a runner so it refuses, without running anything, any op for an app
 * `blocked` names a reason for. Used so Guildhall never touches (and macOS
 * never prompts for) an app you haven't allowed.
 */
export function gateRunner(run: OsaRunner, blocked: (app: App) => string | null): OsaRunner {
  return (script, input, opts) => {
    const app = OP_APP[(input as { op?: string }).op ?? ''];
    const why = app ? blocked(app) : null;
    return why ? Promise.reject(new ConnError(why)) : run(script, input, opts);
  };
}

/** Run one op and unwrap its JSON reply. */
export async function osa<T>(run: OsaRunner, op: string, input: Record<string, unknown> = {}): Promise<T> {
  const app = OP_APP[op];
  let stdout: string;
  try {
    stdout = await run(SCRIPT, { op, ...input }, { timeoutMs: TIMEOUTS[app] });
  } catch (e) {
    if (e instanceof OsaTimeout)
      throw new ConnError(`${app} didn't answer within ${TIMEOUTS[app] / 1000} s. If this is the first time, look for a macOS prompt asking to let Guildhall control ${app}, and click OK.`);
    if (e instanceof ConnError) throw e;
    throw explain(app, (e as Error).message);
  }
  let reply: { ok: boolean; data?: T; error?: string; number?: number };
  try {
    reply = JSON.parse(stdout.trim());
  } catch {
    throw new ConnError(`${app} gave an answer Guildhall could not read.`);
  }
  if (!reply.ok) throw explain(app, reply.error ?? 'failed', reply.number);
  return reply.data as T;
}

// ---------------------------------------------------------------- discovery (for the form)

export interface MacDiscovery {
  mail: { accounts: { name: string; emails: string[]; enabled: boolean }[]; error?: string; off?: boolean };
  calendars: { calendars: { name: string; writable: boolean }[]; error?: string; off?: boolean };
  contacts: { groups: string[]; error?: string; off?: boolean };
}

/** What this Mac has, each app on its own so one refusal doesn't hide the rest. */
export async function discoverMac(run: OsaRunner, blocked: (app: App) => string | null = () => null): Promise<MacDiscovery> {
  type R<T> = { v: T } | { error: string; off?: boolean };
  const ask = <T>(app: App, op: string): Promise<R<T>> => {
    const why = blocked(app);
    if (why) return Promise.resolve({ error: why, off: true });
    return osa<T>(run, op).then((v) => ({ v }), (e: Error) => ({ error: e.message }));
  };
  const [m, c, g] = await Promise.all([
    ask<MacDiscovery['mail']['accounts']>('Mail', 'mailAccounts'),
    ask<MacDiscovery['calendars']['calendars']>('Calendar', 'calendars'),
    ask<string[]>('Contacts', 'groups'),
  ]);
  return {
    mail: 'v' in m ? { accounts: m.v } : { accounts: [], ...m },
    calendars: 'v' in c ? { calendars: dedupe(c.v) } : { calendars: [], ...c },
    contacts: 'v' in g ? { groups: [...new Set(g.v)] } : { groups: [], ...g },
  };
}

/** Calendars are chosen by name; two with one name are one choice (writable if either is). */
const dedupe = (cals: { name: string; writable: boolean }[]) => {
  const m = new Map<string, boolean>();
  for (const c of cals) m.set(c.name, (m.get(c.name) ?? false) || c.writable);
  return [...m].map(([name, writable]) => ({ name, writable }));
};

// ---------------------------------------------------------------- message ids

/** Ids we hand to agents: opaque, and naming the account so it can be checked against the view. */
export const encodeMailId = (account: string, mailbox: string, id: number) => Buffer.from(JSON.stringify([account, mailbox, id])).toString('base64url');
export function decodeMailId(s: string): { account: string; mailbox: string; id: number } {
  try {
    const [account, mailbox, id] = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    if (typeof account === 'string' && typeof mailbox === 'string' && Number.isInteger(id)) return { account, mailbox, id };
  } catch {
    /* fall through */
  }
  throw new ConnError('That is not a message id from search_mail.');
}

// ---------------------------------------------------------------- helpers

const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
const EMAIL = /^[^\s<>@,;"]+@[^\s<>@,;"]+\.[^\s<>@,;"]+$/;
export function addressList(s: string, field: string): string[] {
  const list = oneLine(s)
    .split(/[,;]/)
    .map((a) => a.trim())
    .filter(Boolean)
    .map((a) => a.match(/<([^<>]+)>$/)?.[1] ?? a);
  for (const a of list) if (!EMAIL.test(a)) throw new ConnError(`${field}: not an email address: ${a}`);
  return list;
}

const clamp = (v: unknown, def: number, lo: number, hi: number) => Math.min(Math.max(Number(v) || def, lo), hi);

function date(s: string, field: string): Date {
  const d = new Date(s);
  if (isNaN(d.getTime())) throw new ConnError(`${field}: not a date (use e.g. 2026-12-01 or 2026-12-01T14:30)`);
  return d;
}

/** A date-only string means the start of that day in local time (not UTC midnight). */
const localDate = (s: string, field: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? date(`${s}T00:00`, field) : date(s, field));

const list = (xs: string[]) => (xs.length ? xs.map((x) => `"${x}"`).join(', ') : 'none');

// ---------------------------------------------------------------- driver

interface MailHit {
  account: string;
  mailbox: string;
  id: number;
  subject: string;
  from: string;
  date: string;
  unread: boolean;
}

interface RawEvent {
  calendar: string;
  uid: string;
  title: string;
  start: string;
  end: string;
  location: string;
  allDay: boolean;
  recurrence: string;
  excluded: (string | null)[];
  notes: string;
}

export interface MacEvent {
  calendar: string;
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  notes?: string;
  repeats?: string;
}

/** Turn Calendar's events (repeating ones only at their first occurrence) into the occurrences in [from, to). */
export function eventsInRange(raw: RawEvent[], from: Date, to: Date, max = 200): { events: MacEvent[]; note?: string } {
  const out: MacEvent[] = [];
  let unsupported = 0;
  for (const e of raw) {
    const start = new Date(e.start);
    const end = new Date(e.end);
    const base = { calendar: e.calendar, uid: e.uid, title: e.title, allDay: e.allDay, ...(e.location ? { location: e.location } : {}), ...(e.notes ? { notes: e.notes } : {}) };
    if (!e.recurrence) {
      if (start < to && end > from) out.push({ ...base, start: e.start, end: e.end });
      continue;
    }
    const rule = parseRule(e.recurrence);
    if (!rule) {
      unsupported++;
      out.push({ ...base, start: e.start, end: e.end, repeats: `${e.recurrence} (check Calendar for the dates in this range)` });
      continue;
    }
    const excluded = e.excluded.filter((x): x is string => !!x).map((x) => new Date(x));
    for (const o of expand(start, end, rule, from, to, excluded, max)) out.push({ ...base, start: o.start.toISOString(), end: o.end.toISOString(), repeats: e.recurrence });
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  const note = [
    out.length > max ? `Showing the first ${max} of ${out.length}; ask for a shorter range for the rest.` : '',
    unsupported ? `${unsupported} repeating event(s) use a rule Guildhall can't expand; they are listed once.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { events: out.slice(0, max), ...(note ? { note } : {}) };
}

export function macDriver(ctx: { def: MacDef }, run: OsaRunner = osascriptRunner()): Driver {
  const { def } = ctx;
  const accounts = def.mail.accounts;
  const calendars = def.calendars;
  const contacts = def.contacts;
  const hasContacts = contacts.all || contacts.groups.length > 0;

  /** The account an agent named, if it is in this view (or the only one, when it named none). */
  const pickAccount = (name: string) => {
    if (!accounts.length) throw new ConnError(`${def.name} has no mail accounts.`);
    if (!name) {
      if (accounts.length === 1) return accounts[0];
      throw new ConnError(`Say which account: ${list(accounts)}.`);
    }
    if (!accounts.includes(name)) throw new ConnError(`"${name}" is not in ${def.name}. You may use: ${list(accounts)}.`);
    return name;
  };
  const pickCalendar = (name: string) => {
    if (!calendars.length) throw new ConnError(`${def.name} has no calendars.`);
    if (!name) {
      if (calendars.length === 1) return calendars[0];
      throw new ConnError(`Say which calendar: ${list(calendars)}.`);
    }
    if (!calendars.includes(name)) throw new ConnError(`"${name}" is not in ${def.name}. You may use: ${list(calendars)}.`);
    return name;
  };

  const composeInput = (a: Record<string, unknown>, send: boolean) => {
    const to = addressList(argStr(a, 'to', true), 'to');
    if (!to.length) throw new ConnError('to is required');
    return {
      account: pickAccount(argStr(a, 'account')),
      from: oneLine(argStr(a, 'from')),
      to,
      cc: addressList(argStr(a, 'cc'), 'cc'),
      subject: oneLine(argStr(a, 'subject')),
      body: argStr(a, 'body', true),
      send,
    };
  };
  const emailPreview = (a: Record<string, unknown>) =>
    [
      `Account: ${argStr(a, 'account') || accounts[0] || '?'}${a.from ? ` (from ${argStr(a, 'from')})` : ''}`,
      `To: ${argStr(a, 'to')}`,
      ...(a.cc ? [`Cc: ${argStr(a, 'cc')}`] : []),
      `Subject: ${argStr(a, 'subject')}`,
      '',
      argStr(a, 'body'),
    ].join('\n');

  const accountProp = { account: str(`Mail account to use: ${list(accounts)}${accounts.length === 1 ? ' (the default)' : ''}`) };
  const composeProps = {
    ...accountProp,
    from: str('Sending address, if the account has several (default: its first)'),
    to: str('Recipients, comma-separated'),
    cc: str('Cc recipients, comma-separated'),
    subject: str('Subject'),
    body: str('Plain-text body'),
  };

  const mailTools: ConnTool[] = [
    {
      name: 'search_mail',
      effect: 'read',
      description: `Recent messages in the inbox of ${list(accounts)}, newest first. Filter by unread, sender, subject words and days back. Returns id, account, from, subject, date, unread.`,
      inputSchema: {
        type: 'object',
        properties: {
          ...accountProp,
          unread: { type: 'boolean', description: 'Only unread messages' },
          from: str('Sender name or address contains this'),
          subject: str('Words the subject must contain'),
          days: { type: 'number', description: 'How many days back, 1-365 (default 7)' },
          max: { type: 'number', description: 'Most results, 1-50 (default 20)' },
        },
      },
    },
    {
      name: 'read_mail',
      effect: 'read',
      description: 'Read one message in full (body text, capped), by id from search_mail.',
      inputSchema: { type: 'object', properties: { id: str('Message id from search_mail') }, required: ['id'] },
    },
    {
      name: 'draft_mail',
      effect: 'write',
      description: `Save a draft in Mail (not sent), in one of ${list(accounts)}.`,
      inputSchema: { type: 'object', properties: composeProps, required: ['to', 'body'] },
      summarize: (a) => `Save a Mail draft to ${argStr(a, 'to')}: ${argStr(a, 'subject') || '(no subject)'}`,
      preview: emailPreview,
    },
    {
      name: 'send_mail',
      effect: 'write',
      description: `Send an email from one of ${list(accounts)}.`,
      inputSchema: { type: 'object', properties: composeProps, required: ['to', 'body'] },
      summarize: (a) => `Send email from ${argStr(a, 'account') || accounts[0]} to ${argStr(a, 'to')}: ${argStr(a, 'subject') || '(no subject)'}`,
      preview: emailPreview,
    },
  ];

  const calendarProp = { calendar: str(`Calendar: ${list(calendars)}`) };
  const calendarTools: ConnTool[] = [
    {
      name: 'list_events',
      effect: 'read',
      description: `Events in ${list(calendars)} between two dates (default: the next 7 days), repeating events included.`,
      inputSchema: {
        type: 'object',
        properties: { ...calendarProp, from: str('Start date or time, e.g. 2026-12-01 (default: now)'), to: str('End date or time (default: 7 days after from)') },
      },
    },
    {
      name: 'create_event',
      effect: 'write',
      description: `Add an event to ${list(calendars)}. Times are local unless they say otherwise (e.g. 2026-12-01T14:30).`,
      inputSchema: {
        type: 'object',
        properties: {
          ...calendarProp,
          title: str('Title'),
          start: str('Start, e.g. 2026-12-01T14:30 (or 2026-12-01 for all-day)'),
          end: str('End (default: an hour after start; the next day for all-day)'),
          all_day: { type: 'boolean', description: 'All-day event' },
          location: str('Location'),
          notes: str('Notes'),
        },
        required: ['title', 'start'],
      },
      summarize: (a) => `Add "${argStr(a, 'title')}" to ${argStr(a, 'calendar') || calendars[0]} at ${argStr(a, 'start')}`,
      preview: (a) =>
        [`Calendar: ${argStr(a, 'calendar') || calendars[0] || '?'}`, `Title: ${argStr(a, 'title')}`, `Start: ${argStr(a, 'start')}`, `End: ${argStr(a, 'end') || '(default)'}`, ...(a.location ? [`Location: ${argStr(a, 'location')}`] : []), ...(a.notes ? ['', argStr(a, 'notes')] : [])].join('\n'),
    },
  ];

  const contactTools: ConnTool[] = [
    {
      name: 'find_contacts',
      effect: 'read',
      description: `Find people by name or company in ${contacts.all ? 'your contacts' : `the contact groups ${list(contacts.groups)}`}. Returns names, emails and phone numbers.`,
      inputSchema: { type: 'object', properties: { query: str('Name or company contains this'), max: { type: 'number', description: 'Most results, 1-50 (default 10)' } } },
    },
  ];

  const tools: ConnTool[] = [...(accounts.length ? mailTools : []), ...(calendars.length ? calendarTools : []), ...(hasContacts ? contactTools : [])];

  let cached: { at: number; status: ConnStatus } | undefined;

  return {
    async tools() {
      return tools;
    },

    async call(tool, a): Promise<CallResult> {
      if (!tools.some((t) => t.name === tool)) throw new ConnError(`${def.name} has no tool ${tool}`);
      switch (tool) {
        case 'search_mail': {
          const acct = argStr(a, 'account');
          const hits = await osa<MailHit[]>(run, 'searchMail', {
            accounts: acct ? [pickAccount(acct)] : accounts,
            unread: a.unread === true,
            from: oneLine(argStr(a, 'from')),
            words: oneLine(argStr(a, 'subject')).split(/\s+/).filter(Boolean),
            days: clamp(a.days, 7, 1, 365),
            max: clamp(a.max, 20, 1, 50),
          });
          // The script was only given accounts in the view; check again in case Mail returned something odd.
          const mine = hits.filter((h) => accounts.includes(h.account));
          return {
            message: `${mine.length} message(s) in ${acct || list(accounts)}`,
            data: mine.map(({ id, mailbox, ...h }) => ({ id: encodeMailId(h.account, mailbox, id), ...h })),
          };
        }
        case 'read_mail': {
          const ref = decodeMailId(argStr(a, 'id', true));
          if (!accounts.includes(ref.account)) throw new ConnError(`That message is in "${ref.account}", which is not in ${def.name}.`);
          const m = await osa<Record<string, unknown>>(run, 'readMail', { ...ref, cap: 20_000 });
          return { message: `Email in ${ref.account}`, data: { ...m, id: argStr(a, 'id') } };
        }
        case 'draft_mail':
        case 'send_mail': {
          const input = composeInput(a, tool === 'send_mail');
          const r = await osa<{ from: string }>(run, 'compose', input);
          return { message: input.send ? `Sent from ${r.from} to ${input.to.join(', ')}.` : `Draft saved in ${input.account} (Mail → Drafts). It has not been sent.` };
        }
        case 'list_events': {
          const only = argStr(a, 'calendar');
          const from = a.from ? localDate(argStr(a, 'from'), 'from') : new Date();
          const to = a.to ? localDate(argStr(a, 'to'), 'to') : new Date(from.getTime() + 7 * 86_400_000);
          if (to <= from) throw new ConnError('to must be after from');
          if (to.getTime() - from.getTime() > 366 * 86_400_000) throw new ConnError('Ask for a year or less at a time.');
          const raw = await osa<RawEvent[]>(run, 'listEvents', { calendars: only ? [pickCalendar(only)] : calendars, from: from.toISOString(), to: to.toISOString() });
          const { events, note } = eventsInRange(
            raw.filter((e) => calendars.includes(e.calendar)),
            from,
            to,
          );
          return { message: `${events.length} event(s) from ${from.toLocaleString()} to ${to.toLocaleString()}${note ? `. ${note}` : ''}`, data: events };
        }
        case 'create_event': {
          const calendar = pickCalendar(argStr(a, 'calendar'));
          const allDay = a.all_day === true;
          const start = localDate(argStr(a, 'start', true), 'start');
          const end = a.end ? localDate(argStr(a, 'end'), 'end') : new Date(start.getTime() + (allDay ? 86_400_000 : 3_600_000));
          if (end <= start) throw new ConnError('end must be after start');
          const title = oneLine(argStr(a, 'title', true));
          await osa(run, 'createEvent', { calendar, title, start: start.toISOString(), end: end.toISOString(), allDay, location: oneLine(argStr(a, 'location')), notes: argStr(a, 'notes') });
          return { message: `Added "${title}" to ${calendar} on ${start.toLocaleString()}.` };
        }
        case 'find_contacts': {
          const people = await osa<unknown[]>(run, 'findContacts', {
            query: oneLine(argStr(a, 'query')),
            all: contacts.all,
            groups: contacts.groups,
            max: clamp(a.max, 10, 1, 50),
          });
          return { message: `${people.length} contact(s)`, data: people };
        }
      }
      throw new ConnError(`unknown tool ${tool}`);
    },

    async status(): Promise<ConnStatus> {
      // The panel asks often; asking the apps launches them, so don't repeat it every few seconds.
      if (cached && Date.now() - cached.at < 60_000) return cached.status;
      const status = await check();
      cached = { at: Date.now(), status };
      return status;
    },
  };

  async function check(): Promise<ConnStatus> {
    if (!tools.length) return { ok: false, message: 'This view has no mail accounts, calendars or contacts yet. Edit it and tick some.' };
    const parts: string[] = [];
    const problems: string[] = [];
    try {
      if (accounts.length) {
        const have = (await osa<{ name: string }[]>(run, 'mailAccounts')).map((x) => x.name);
        const gone = accounts.filter((x) => !have.includes(x));
        if (gone.length) problems.push(`Mail has no account called ${list(gone)} any more.`);
        parts.push(`${accounts.length - gone.length} mail account(s)`);
      }
      if (calendars.length) {
        const have = (await osa<{ name: string }[]>(run, 'calendars')).map((x) => x.name);
        const gone = calendars.filter((x) => !have.includes(x));
        if (gone.length) problems.push(`Calendar has no calendar called ${list(gone)} any more.`);
        parts.push(`${calendars.length - gone.length} calendar(s)`);
      }
      if (hasContacts) {
        const have = await osa<string[]>(run, 'groups');
        const gone = contacts.groups.filter((x) => !have.includes(x));
        if (gone.length) problems.push(`Contacts has no group called ${list(gone)} any more.`);
        parts.push(contacts.all ? 'all contacts' : `${contacts.groups.length - gone.length} contact group(s)`);
      }
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    if (problems.length) return { ok: false, message: problems.join(' ') };
    return { ok: true, message: `Reading ${parts.join(', ')} through this Mac’s apps.` };
  }
}
