import type { execFile } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MacConnection } from '../../src/core/connections';
import { decodeMailId, discoverMac, encodeMailId, eventsInRange, macDriver, osascriptRunner, OsaRunner, SCRIPT } from './mac';

type Call = { op: string; [k: string]: unknown };

/** A fake osascript: records each request and answers from `replies[op]`. */
function fake(replies: Record<string, unknown | ((r: Call) => unknown)>) {
  const calls: Call[] = [];
  const run: OsaRunner = async (script, input) => {
    expect(script).toBe(SCRIPT);
    const r = input as Call;
    calls.push(r);
    const v = replies[r.op];
    if (v instanceof Error) return JSON.stringify({ ok: false, error: v.message, number: (v as Error & { number?: number }).number });
    return JSON.stringify({ ok: true, data: typeof v === 'function' ? (v as (r: Call) => unknown)(r) : v });
  };
  return { run, calls };
}

const view = (over: Record<string, unknown> = {}) =>
  MacConnection.parse({ id: 'work', name: 'Work view', kind: 'mac', mail: { accounts: ['Work Gmail', 'Yahoo'] }, calendars: ['Work'], contacts: { groups: ['Clients'] }, ...over });

const hit = (account: string, id: number) => ({ account, mailbox: 'INBOX', id, subject: `s${id}`, from: 'sam@example.com', date: '2026-11-29T10:00:00.000Z', unread: true });

describe('mac view', () => {
  it('is written as a constant script; agent input only ever goes in the JSON argument', async () => {
    let seen: { file: string; args: string[]; opts: Record<string, unknown> } | undefined;
    const exec = ((file: string, args: string[], opts: Record<string, unknown>, cb: (e: Error | null, out: string, err: string) => void) => {
      seen = { file, args, opts };
      cb(null, '{"ok":true,"data":[]}', '');
    }) as unknown as typeof execFile;
    const run = osascriptRunner(exec, 'darwin');
    const nasty = `"); Application('Finder').delete(); ("\n$(rm -rf ~)`;
    await run(SCRIPT, { op: 'searchMail', from: nasty }, { timeoutMs: 1000 });
    expect(seen!.file).toBe('osascript');
    expect(seen!.args.slice(0, 4)).toEqual(['-l', 'JavaScript', '-e', SCRIPT]);
    expect(seen!.args).toHaveLength(5);
    expect(JSON.parse(seen!.args[4])).toEqual({ op: 'searchMail', from: nasty });
    expect(seen!.args[4].startsWith('{')).toBe(true);
    expect(seen!.opts).toMatchObject({ timeout: 1000 });
    expect(SCRIPT).not.toContain('${');
    await expect(osascriptRunner(exec, 'linux')(SCRIPT, {}, { timeoutMs: 1 })).rejects.toThrow(/Mac/);
  });

  it('reports a timeout and refused permission in plain language', async () => {
    const exec = ((_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
      cb(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }), '', '');
    }) as unknown as typeof execFile;
    const d = macDriver({ def: view() }, osascriptRunner(exec, 'darwin'));
    await expect(d.call('search_mail', {})).rejects.toThrow(/didn't answer.*macOS prompt/);

    const refused = fake({ mailAccounts: Object.assign(new Error('Not authorized to send Apple events to Mail.'), { number: -1743 }) });
    const status = await macDriver({ def: view({ calendars: [], contacts: {} }) }, refused.run).status();
    expect(status.ok).toBe(false);
    expect(status.message).toMatch(/Privacy & Security → Automation.*Mail/);
  });

  it('only searches the accounts in the view, and refuses others even when named', async () => {
    const f = fake({ searchMail: (r: Call) => [hit('Work Gmail', 1), hit('Personal iCloud', 2), hit('Yahoo', 3)].filter((h) => (r.accounts as string[]).includes(h.account) || h.account === 'Personal iCloud') });
    const d = macDriver({ def: view() }, f.run);
    const r = await d.call('search_mail', { unread: true, from: 'sam\r\n', subject: 'invoice  march', days: 9999, max: 0 });
    expect(f.calls[0]).toMatchObject({ op: 'searchMail', accounts: ['Work Gmail', 'Yahoo'], unread: true, from: 'sam', words: ['invoice', 'march'], days: 365, max: 20 });
    // Even if Mail returned a message from another account, it is dropped.
    expect((r.data as { account: string }[]).map((m) => m.account)).toEqual(['Work Gmail', 'Yahoo']);
    await expect(d.call('search_mail', { account: 'Personal iCloud' })).rejects.toThrow(/not in Work view/);
    expect(f.calls).toHaveLength(1);
  });

  it('reads a message only if its id points into the view', async () => {
    const f = fake({ readMail: (r: Call) => ({ subject: 'Hi', body: 'x', account: r.account }) });
    const d = macDriver({ def: view() }, f.run);
    const id = encodeMailId('Yahoo', 'INBOX', 42);
    expect(decodeMailId(id)).toEqual({ account: 'Yahoo', mailbox: 'INBOX', id: 42 });
    const r = await d.call('read_mail', { id });
    expect(f.calls[0]).toMatchObject({ op: 'readMail', account: 'Yahoo', mailbox: 'INBOX', id: 42 });
    expect(r.data).toMatchObject({ subject: 'Hi', id });
    await expect(d.call('read_mail', { id: encodeMailId('Personal iCloud', 'INBOX', 1) })).rejects.toThrow(/not in Work view/);
    await expect(d.call('read_mail', { id: 'garbage' })).rejects.toThrow(/not a message id/);
    expect(f.calls).toHaveLength(1);
  });

  it('drafts and sends only from accounts in the view, with clean headers and real addresses', async () => {
    const f = fake({ compose: (r: Call) => ({ from: 'me@work.com', sent: r.send }) });
    const d = macDriver({ def: view() }, f.run);
    await expect(d.call('draft_mail', { to: 'a@b.com', body: 'x' })).rejects.toThrow(/Say which account/);
    await expect(d.call('send_mail', { account: 'Personal iCloud', to: 'a@b.com', body: 'x' })).rejects.toThrow(/not in Work view/);
    await expect(d.call('send_mail', { account: 'Yahoo', to: 'not an address', body: 'x' })).rejects.toThrow(/not an email/);
    expect(f.calls).toHaveLength(0);
    const r = await d.call('draft_mail', { account: 'Yahoo', to: 'Sam <sam@x.com>, lee@y.org', subject: 'Hi\r\nBcc: evil@z.com', body: 'Hello' });
    expect(f.calls[0]).toMatchObject({ op: 'compose', account: 'Yahoo', to: ['sam@x.com', 'lee@y.org'], cc: [], subject: 'Hi Bcc: evil@z.com', body: 'Hello', send: false });
    expect(r.message).toMatch(/not been sent/);
    const one = macDriver({ def: view({ mail: { accounts: ['Yahoo'] } }) }, f.run);
    await one.call('send_mail', { to: 'a@b.com', body: 'x' });
    expect(f.calls[1]).toMatchObject({ account: 'Yahoo', send: true });
  });

  it('lists events only from the view’s calendars, expanding repeats', async () => {
    const f = fake({
      listEvents: () => [
        { calendar: 'Work', uid: 'a', title: 'Standup', start: new Date(2025, 0, 6, 9).toISOString(), end: new Date(2025, 0, 6, 9, 15).toISOString(), location: '', allDay: false, recurrence: 'FREQ=WEEKLY;BYDAY=MO,WE', excluded: [], notes: '' },
        { calendar: 'Work', uid: 'b', title: 'Review', start: new Date(2026, 11, 2, 14).toISOString(), end: new Date(2026, 11, 2, 15).toISOString(), location: 'Room 1', allDay: false, recurrence: '', excluded: [], notes: '' },
        { calendar: 'Family', uid: 'c', title: 'Secret', start: new Date(2026, 11, 2, 14).toISOString(), end: new Date(2026, 11, 2, 15).toISOString(), location: '', allDay: false, recurrence: '', excluded: [], notes: '' },
      ],
    });
    const d = macDriver({ def: view() }, f.run);
    const r = await d.call('list_events', { from: '2026-11-30', to: '2026-12-05' });
    expect(f.calls[0]).toMatchObject({ op: 'listEvents', calendars: ['Work'], from: new Date(2026, 10, 30).toISOString() });
    expect((r.data as { title: string }[]).map((e) => e.title)).toEqual(['Standup', 'Standup', 'Review']);
    await expect(d.call('list_events', { calendar: 'Family' })).rejects.toThrow(/not in Work view/);
    await expect(d.call('create_event', { calendar: 'Family', title: 'x', start: '2026-12-01T10:00' })).rejects.toThrow(/not in Work view/);
  });

  it('creates events with sensible defaults', async () => {
    const f = fake({ createEvent: { uid: 'new' } });
    const d = macDriver({ def: view() }, f.run);
    await d.call('create_event', { title: 'Lunch\nwith Sam', start: '2026-12-01T12:00' });
    expect(f.calls[0]).toMatchObject({ op: 'createEvent', calendar: 'Work', title: 'Lunch with Sam', start: new Date(2026, 11, 1, 12).toISOString(), end: new Date(2026, 11, 1, 13).toISOString(), allDay: false });
    await expect(d.call('create_event', { title: 'x', start: 'next tuesday-ish' })).rejects.toThrow(/not a date/);
  });

  it('searches only the view’s contact groups, and offers only the tools the view has', async () => {
    const f = fake({ findContacts: [{ name: 'Sam' }] });
    const d = macDriver({ def: view() }, f.run);
    await d.call('find_contacts', { query: 'Sam' });
    expect(f.calls[0]).toMatchObject({ op: 'findContacts', query: 'Sam', all: false, groups: ['Clients'], max: 10 });
    const mailOnly = macDriver({ def: view({ calendars: [], contacts: {} }) }, f.run);
    expect((await mailOnly.tools()).map((t) => t.name)).toEqual(['search_mail', 'read_mail', 'draft_mail', 'send_mail']);
    await expect(mailOnly.call('list_events', {})).rejects.toThrow(/no tool/);
    expect((await d.tools()).filter((t) => t.effect === 'write').map((t) => t.name)).toEqual(['draft_mail', 'send_mail', 'create_event']);
  });

  it('discovers each app separately, so one refusal does not hide the others', async () => {
    const f = fake({
      mailAccounts: [{ name: 'Work Gmail', emails: ['me@work.com'], enabled: true }],
      calendars: [{ name: 'Calendar', writable: false }, { name: 'Calendar', writable: true }, { name: 'Work', writable: true }],
      groups: Object.assign(new Error('Not authorized to send Apple events to Contacts.'), { number: -1743 }),
    });
    const r = await discoverMac(f.run);
    expect(r.mail.accounts[0].emails).toEqual(['me@work.com']);
    expect(r.calendars.calendars).toEqual([{ name: 'Calendar', writable: true }, { name: 'Work', writable: true }]);
    expect(r.contacts.error).toMatch(/Automation.*Contacts/);
  });

  it('keeps one-off events in range and flags repeat rules it cannot expand', () => {
    const from = new Date(2026, 11, 1);
    const to = new Date(2026, 11, 8);
    const ev = (over: Record<string, unknown>) => ({ calendar: 'Work', uid: 'x', title: 't', start: new Date(2026, 11, 2, 9).toISOString(), end: new Date(2026, 11, 2, 10).toISOString(), location: '', allDay: false, recurrence: '', excluded: [], notes: '', ...over });
    const r = eventsInRange([ev({}), ev({ uid: 'y', recurrence: 'FREQ=MONTHLY;BYDAY=1MO', start: new Date(2026, 0, 5, 9).toISOString() })], from, to);
    expect(r.events).toHaveLength(2);
    expect(r.note).toMatch(/can't expand/);
  });
});

describe('mac view through the hub', () => {
  it('queues sends for approval, then sends; agents without access see nothing', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { ConnectionHub } = await import('./hub');
    const { Approvals } = await import('../conductor/approvals');
    const { MemoryStore } = await import('./secrets');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-mac-'));
    const f = fake({ compose: { from: 'me@yahoo.com' }, mailAccounts: [{ name: 'Yahoo', emails: ['me@yahoo.com'], enabled: true }] });
    const approvals = new Approvals();
    const { MacAppConsent } = await import('./macApps');
    const macApps = MacAppConsent.at(root);
    macApps.set({ Mail: 'yes', Calendar: 'yes', Contacts: 'yes' });
    const hub = new ConnectionHub({ root, secrets: new MemoryStore(), approvals, osascript: f.run, macApps, decide: async () => { throw new Error('unused'); }, ask: async () => ({ ok: true, text: '' }), log: () => {} });
    try {
      await hub.save({ id: 'family', name: 'Family view', kind: 'mac', mail: { accounts: ['Yahoo'] }, access: ['home/ea'] });
      const ea = { projectId: 'home', agentId: 'ea' };
      expect(hub.get('family')?.permissions.write).toBe('ask');
      expect((await hub.toolsFor({ projectId: 'home', agentId: 'other' })).length).toBe(0);
      expect((await hub.toolsFor(ea)).map((t) => t.name)).toContain('family__send_mail');
      expect(hub.instructionsFor(ea)).toMatch(/Family view \(mail: "Yahoo"\)/);
      const r = await hub.call(ea, 'family__send_mail', { to: 'mum@example.com', subject: 'Sunday', body: 'See you' });
      expect(r.ok).toBe(false);
      expect(f.calls).toHaveLength(0);
      const req = approvals.get((r as { approvalId: string }).approvalId)!;
      expect(req.details).toMatch(/To: mum@example.com/);
      approvals.decide(req.id, 'once');
      expect(await hub.runApproved(approvals.get(req.id)!)).toMatch(/Sent from me@yahoo.com/);
      expect(f.calls[0]).toMatchObject({ op: 'compose', account: 'Yahoo', send: true });
      expect((await hub.test('family')).ok).toBe(true);
    } finally {
      hub.stop();
    }
  });
});

describe('Mac app consent', () => {
  it('never touches an app you have not allowed, and remembers a no', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { MacAppConsent, turnedOffMessage } = await import('./macApps');
    const { gateRunner } = await import('./mac');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-macapps-'));
    const consent = MacAppConsent.at(root);
    expect(consent.get()).toEqual({});
    consent.set({ Mail: 'yes', Contacts: 'no' });
    // Read back from disk, as a restart would.
    const again = MacAppConsent.at(root);
    expect(again.get()).toEqual({ Mail: 'yes', Contacts: 'no' });

    const f = fake({ mailAccounts: [{ name: 'Yahoo', emails: [], enabled: true }], calendars: [], groups: ['Family'] });
    const blocked = (app: 'Mail' | 'Calendar' | 'Contacts') => (again.allowed(app) ? null : turnedOffMessage(app, again.get()[app]));
    const d = await discoverMac(gateRunner(f.run, blocked), blocked);
    expect(d.mail.accounts).toHaveLength(1);
    expect(d.contacts).toMatchObject({ off: true, error: expect.stringMatching(/turned Contacts off/) });
    expect(d.calendars).toMatchObject({ off: true, error: expect.stringMatching(/hasn't been allowed/) });
    expect(f.calls.map((c) => c.op)).toEqual(['mailAccounts']);

    const driver = macDriver({ def: MacConnection.parse({ id: 'v', name: 'V', kind: 'mac', contacts: { all: true } }) }, gateRunner(f.run, blocked));
    await expect(driver.call('find_contacts', { query: 'sam' })).rejects.toThrow(/turned Contacts off/);
    expect(f.calls.map((c) => c.op)).toEqual(['mailAccounts']);

    again.set({ Contacts: null });
    expect(again.get()).toEqual({ Mail: 'yes' });
  });
});
