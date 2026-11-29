import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Actions } from '../conductor/actions';
import { Approvals } from '../conductor/approvals';
import { ConnectionHub } from '../connections/hub';
import { MemoryStore } from '../connections/secrets';
import { GuildDb } from '../data/db';
import { loadWorkforceFromDisk } from '../workforceFiles';
import { ChiefOfStaff } from './chief';

const hubs: ConnectionHub[] = [];
afterEach(() => hubs.splice(0).forEach((h) => h.stop()));

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-chief-'));
  await fs.mkdir(path.join(root, 'workforce/specialists'), { recursive: true });
  await fs.mkdir(path.join(root, 'workforce/projects'), { recursive: true });
  await fs.writeFile(path.join(root, 'workforce/specialists/inbox-triager.yaml'), 'id: inbox-triager\nname: Triage\nrole: Sorts email\n');
  const approvals = new Approvals();
  const hub = new ConnectionHub({ root, secrets: new MemoryStore(), approvals, ask: async () => ({ ok: true, text: '' }), decide: async () => ({}) as never, log: () => {} });
  hubs.push(hub);
  const started: unknown[] = [];
  const saved: unknown[] = [];
  const ui: unknown[] = [];
  const actions = new Actions({ root, approvals, startTask: async () => {} });
  const chief = new ChiefOfStaff({
    root, approvals, hub, actions,
    db: new GuildDb(':memory:'),
    router: {} as never,
    service: { start: async (t: unknown) => (started.push(t), { accepted: true, done: Promise.resolve({ ok: true, text: '' }) }) } as never,
    broadcast: (e) => ui.push(e),
    mcp: () => ({ release: () => {} }),
    scheduler: { list: () => saved, save: async (input: unknown) => (saved.push(input), input as never) },
  });
  return { root, chief, started, ui, hub, saved };
}

describe('chief of staff tools', () => {
  it('hires an EA as an employee, gives it a project and a team', async () => {
    const { root, chief } = await setup();
    const t = chief.tools;
    expect(await t.hire_employee({ name: 'Ava', role: 'Executive assistant', persona: 'Personal' })).toMatchObject({ ok: true, data: { id: 'executive-assistant' } });
    expect(await t.create_project({ name: 'Inbox triage', owner: 'executive-assistant' })).toMatchObject({ ok: true, data: { id: 'inbox-triage' } });
    expect(await t.add_to_team({ team: 'executive-assistant', specialist: 'inbox-triager', as: 'personal-gmail' })).toMatchObject({ ok: true });
    const wf = loadWorkforceFromDisk(root);
    const ea = wf.projects.find((p) => p.def.id === 'executive-assistant')!;
    expect(ea.def.kind).toBe('agent');
    expect(ea.agents.map((a) => a.id)).toEqual(['generalist', 'personal-gmail']);
    expect(ea.agents[0]).toMatchObject({ name: 'Ava', role: 'Executive assistant' });
    expect(ea.tree.childIds).toEqual(['inbox-triage']);
    expect(chief.overview()).toMatchObject({ ok: true, data: { employees: [expect.objectContaining({ name: "Ava" })] } });
  });

  it('turns a project into an employee', async () => {
    const { root, chief } = await setup();
    await chief.tools.create_project({ name: 'Executive Assistant' });
    expect(await chief.tools.update({ id: 'executive-assistant', kind: 'agent', role: 'EA' })).toMatchObject({ ok: true });
    expect(loadWorkforceFromDisk(root).projects[0].def.kind).toBe('agent');
  });

  it('sets up an account without secrets, opens the form, and manages access', async () => {
    const { chief, ui, hub } = await setup();
    const r = await chief.tools.set_up_account({ kind: 'gmail', name: 'Personal Gmail', access: ['ea/personal-gmail'] });
    expect(r).toMatchObject({ ok: true, data: { id: 'personal-gmail' } });
    expect(ui).toContainEqual(expect.objectContaining({ type: 'ui', open: 'connections', connectionId: 'personal-gmail' }));
    await chief.tools.give_access({ connection: 'personal-gmail', agent: 'ea/generalist', allow: true });
    expect(hub.get('personal-gmail')!.access).toEqual(['ea/personal-gmail', 'ea/generalist']);
    await chief.tools.give_access({ connection: 'personal-gmail', agent: 'ea/personal-gmail', allow: false });
    expect(hub.get('personal-gmail')!.access).toEqual(['ea/generalist']);
  });

  it('assigns work into the team’s group chat', async () => {
    const { chief, started } = await setup();
    await chief.tools.assign({ team: 'ea', task: 'Brief me on today' });
    expect(started[0]).toMatchObject({ projectId: 'ea', agentId: 'generalist', from: 'chief-of-staff', thread: 'group:ea' });
  });

  it('sets up a Yahoo mailbox and a weekday briefing', async () => {
    const { chief, hub, saved } = await setup();
    expect(await chief.tools.set_up_account({ kind: 'imap', name: 'Yahoo', email: 'me@yahoo.com', access: ['ea/yahoo'] })).toMatchObject({ ok: true, message: expect.stringMatching(/app password/) });
    expect(hub.get('yahoo')).toMatchObject({ kind: 'imap', provider: 'yahoo', email: 'me@yahoo.com' });
    await chief.tools.set_up_account({ kind: 'imap', name: 'Personal Gmail', email: 'me@gmail.com' });
    expect(hub.get('personal-gmail')).toMatchObject({ kind: 'imap', provider: 'gmail' });
    expect(await chief.tools.schedule({ name: 'Morning briefing', team: 'ea', task: 'Brief me', every: 'weekdays 7:30' })).toMatchObject({ ok: true });
    expect(saved[0]).toMatchObject({ id: 'morning-briefing', project: 'ea', agent: 'generalist', every: 'weekdays 7:30' });
  });
});
