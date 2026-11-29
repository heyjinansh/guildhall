import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadWorkforceFromDisk } from '../workforceFiles';
import { Actions } from './actions';
import { Approvals } from './approvals';

let root: string;
let actions: Actions;
let approvals: Approvals;
let started: { projectId: string; agentId: string; prompt: string; from?: string; thread?: string }[];

const w = (rel: string, text: string) => fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }).then(() => fs.writeFile(path.join(root, rel), text));

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-'));
  await w('workforce/specialists/drafter.yaml', 'id: drafter\nname: Drafter\nrole: Writes\nvariants: [{ id: work }]\n');
  await w('workforce/projects/bridge.yaml', '# my bridge\nid: bridge\nname: Bridge\npersona: { name: Work, emoji: 💼 }\nlimits: { maxDepth: 1, maxAgents: 4 }\ngeneralist: { name: Bridge Lead }\nteam: [{ template: drafter, variant: work, as: comms }]\n');
  await w('workforce/projects/home.yaml', 'id: home\nname: Home\npersona: { name: Personal, emoji: 🏠 }\ngeneralist: { name: Chief }\n');
  await w('demo/workforce/specialists/financier.yaml', 'id: financier\nname: Financier\nrole: Budgets\n');
  await w('demo/workforce/specialists/engineer.yaml', 'id: engineer\nname: Engineer\nrole: Builds\nsubteam: [safety]\n');
  await w('demo/workforce/specialists/safety.yaml', 'id: safety\nname: Safety\nrole: Checks\n');
  approvals = new Approvals();
  started = [];
  actions = new Actions({ root, approvals, startTask: async (t) => void started.push(t), now: () => new Date('2026-11-29T12:00:00Z') });
});

const G = (projectId: string) => ({ projectId, agentId: 'generalist' });
const wf = () => loadWorkforceFromDisk(root);

describe('hiring', () => {
  it('lets a generalist hire a replica from the library, keeping comments', async () => {
    const r = await actions.hireSpecialist(G('bridge'), { template: 'financier' });
    expect(r).toMatchObject({ ok: true, data: { agentId: 'financier' } });
    expect(await fs.readFile(path.join(root, 'workforce/specialists/financier.yaml'), 'utf8')).toContain('Financier');
    const text = await fs.readFile(path.join(root, 'workforce/projects/bridge.yaml'), 'utf8');
    expect(text).toContain('# my bridge');
    expect(text).toMatch(/hiredBy: generalist/);
    const bridge = wf().projects.find((p) => p.def.id === 'bridge')!;
    expect(wf().errors).toEqual([]);
    expect(bridge.agents.map((a) => a.id)).toContain('financier');
    expect(bridge.channels.some((c) => c.from === 'generalist' && c.to === 'financier')).toBe(true);
  });

  it('only lets generalists hire', async () => {
    await expect(actions.hireSpecialist({ projectId: 'bridge', agentId: 'comms' }, { template: 'financier' })).rejects.toThrow(/Only a project generalist/);
  });

  it('points to propose_specialist for unknown kinds', async () => {
    expect(await actions.hireSpecialist(G('bridge'), { template: 'astrologer' })).toMatchObject({ ok: false, message: expect.stringMatching(/propose_specialist/) });
  });

  it('enforces the agents-per-project limit, counting sub-teams', async () => {
    // bridge has generalist + comms (2 of 4); engineer brings safety too → 4: ok
    expect((await actions.hireSpecialist(G('bridge'), { template: 'engineer' })).ok).toBe(true);
    expect(await actions.hireSpecialist(G('bridge'), { template: 'financier' })).toMatchObject({ ok: false, message: expect.stringMatching(/limit is 4/) });
  });

  it('needs approval for a brand-new kind of specialist, then creates and hires it', async () => {
    const r = await actions.proposeSpecialist(G('home'), { id: 'painter', name: 'Painting Planner', role: 'Plans painting', reason: 'House painting' });
    expect(r).toMatchObject({ ok: false, approvalId: expect.any(String) });
    expect(wf().specialists.has('painter')).toBe(false);
    const req = approvals.decide(r.ok ? '' : r.approvalId!, 'once');
    await actions.applyApprovedSpecialist(req.payload as never, G('home'));
    expect(wf().projects.find((p) => p.def.id === 'home')!.agents.map((a) => a.id)).toContain('painter');
  });
});

describe('sub-projects', () => {
  it('creates a sub-project that inherits persona, and enforces depth', async () => {
    const r = await actions.createSubproject(G('bridge'), { name: 'Launch Event', goals: ['Open day'] });
    expect(r).toMatchObject({ ok: true, data: { projectId: 'launch-event' } });
    const sub = wf().projects.find((p) => p.def.id === 'launch-event')!;
    expect(sub.tree).toMatchObject({ parentId: 'bridge', depth: 1, persona: { name: 'Work' } });
    // maxDepth is 1, so the sub-project can't have its own sub-project
    expect(await actions.createSubproject(G('launch-event'), { name: 'Catering' })).toMatchObject({ ok: false, message: expect.stringMatching(/levels deep/) });
  });
});

describe('delegation', () => {
  it('lets a generalist delegate in its project and to a direct sub-project generalist only', async () => {
    await actions.createSubproject(G('bridge'), { name: 'Launch Event' });
    expect((await actions.delegateTask(G('bridge'), { agent: 'comms', prompt: 'Draft the invite' })).ok).toBe(true);
    expect((await actions.delegateTask(G('bridge'), { agent: 'generalist', project: 'launch-event', prompt: 'Plan it' })).ok).toBe(true);
    expect(started.map((s) => `${s.projectId}/${s.agentId}`)).toEqual(['bridge/comms', 'launch-event/generalist']);
    // Hand-offs are recorded as coming from the delegator, in the target project's group chat.
    expect(started[0]).toMatchObject({ prompt: 'Draft the invite', from: 'bridge/generalist', thread: 'group:bridge' });
    expect((await actions.delegateTask(G('bridge'), { agent: 'generalist', project: 'home', prompt: 'x' })).ok).toBe(false);
  });
});

describe('vault access', () => {
  beforeEach(async () => {
    await w('.guildhall/vaults/home/memory/payments.md', 'card on file: ****1234');
    await w('.guildhall/vaults/bridge/AGENTS.md', 'bridge vault');
  });

  it('allows reading inside your own tree', async () => {
    await actions.createSubproject(G('bridge'), { name: 'Launch Event' });
    expect(await actions.readVault(G('launch-event'), { project: 'bridge' })).toMatchObject({ ok: true, data: 'bridge vault' });
  });

  it('asks before crossing trees; "once" allows a single read', async () => {
    const r = await actions.readVault(G('bridge'), { project: 'home', path: 'memory/payments.md', reason: 'need card' });
    expect(r).toMatchObject({ ok: false, approvalId: expect.any(String) });
    approvals.decide(r.ok ? '' : r.approvalId!, 'once');
    expect(await actions.readVault(G('bridge'), { project: 'home', path: 'memory/payments.md' })).toMatchObject({ ok: true });
    expect((await actions.readVault(G('bridge'), { project: 'home', path: 'memory/payments.md' })).ok).toBe(false);
  });

  it('"always" keeps working; "deny" does not grant', async () => {
    const r1 = await actions.readVault(G('bridge'), { project: 'home' });
    approvals.decide(r1.ok ? '' : r1.approvalId!, 'deny');
    expect((await actions.readVault(G('bridge'), { project: 'home' })).ok).toBe(false);
    const r2 = await actions.readVault(G('bridge'), { project: 'home' });
    approvals.decide(r2.ok ? '' : r2.approvalId!, 'always');
    expect((await actions.readVault(G('bridge'), { project: 'home', path: 'memory' })).ok).toBe(true);
    expect((await actions.readVault(G('bridge'), { project: 'home', path: 'memory' })).ok).toBe(true);
  });

  it('blocks paths that escape the vault', async () => {
    expect((await actions.readVault(G('bridge'), { project: 'bridge', path: '../home/memory/payments.md' })).ok).toBe(false);
  });
});
