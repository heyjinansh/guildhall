import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createHandlers } from '../../../server/workforceApi';
import { buildWorkforce } from '../workforce';

const spec = (yaml: string) => ({ path: 's.yaml', text: yaml });
const proj = (yaml: string) => ({ path: 'p.yaml', text: yaml });

const DRAFTER = `
id: drafter
name: Drafter
role: Writes
instructions: Draft carefully.
voice: Neutral
skills: [drafting]
subteam: [checker]
variants:
  - { id: personal, voice: Warm, skills: [emoji] }
  - { id: work, voice: Formal }
`;
const CHECKER = `{ id: checker, name: Checker, role: Proofreads }`;

describe('buildWorkforce', () => {
  it('clones specialists, applies variants and expands sub-teams', () => {
    const wf = buildWorkforce(
      [spec(DRAFTER), spec(CHECKER)],
      [proj(`
id: home
name: Home
generalist: { name: Lead }
team:
  - { template: drafter, variant: personal, as: d }
channels:
  - { from: generalist, to: d, carries: priorities }
  - { from: d.checker, to: generalist, carries: reports }
`)],
    );
    expect(wf.errors).toEqual([]);
    const p = wf.projects[0];
    expect(p.agents.map((a) => a.id)).toEqual(['generalist', 'd', 'd.checker']);
    const d = p.agents.find((a) => a.id === 'd')!;
    expect(d.variantId).toBe('personal');
    expect(d.voice).toBe('Warm');
    expect(d.skills).toEqual(['drafting', 'emoji']);
    expect(d.instructions).toContain('Draft carefully.');
    // explicit 2 + implicit lead↔sub-team 2
    expect(p.channels).toHaveLength(4);
  });

  it('reports unknown templates, variants and channel endpoints', () => {
    const wf = buildWorkforce(
      [spec(DRAFTER), spec(CHECKER)],
      [proj(`
id: x
name: X
generalist: { name: G }
team:
  - { template: nope }
  - { template: drafter, variant: missing }
channels:
  - { from: generalist, to: ghost, carries: tasks }
`)],
    );
    expect(wf.errors.join('\n')).toMatch(/unknown specialist template "nope"/);
    expect(wf.errors.join('\n')).toMatch(/no variant "missing"/);
    expect(wf.errors.join('\n')).toMatch(/unknown agent "ghost"/);
  });

  it('guards against sub-team cycles', () => {
    const wf = buildWorkforce(
      [spec(`{ id: a, name: A, role: r, subteam: [b] }`), spec(`{ id: b, name: B, role: r, subteam: [a] }`)],
      [proj(`{ id: p, name: P, generalist: { name: G }, team: [{ template: a }] }`)],
    );
    expect(wf.projects[0].agents.map((x) => x.id)).toEqual(['generalist', 'a', 'a.b']);
    expect(wf.errors.join()).toMatch(/cycle/);
  });

  it('ships a valid demo workforce', async () => {
    const root = path.resolve(__dirname, '../../../demo/workforce');
    const load = async (d: string) =>
      Promise.all(
        (await fs.readdir(path.join(root, d))).map(async (f) => ({ path: f, text: await fs.readFile(path.join(root, d, f), 'utf8') })),
      );
    const wf = buildWorkforce(await load('specialists'), await load('projects'));
    expect(wf.errors).toEqual([]);
    expect(wf.projects.length).toBeGreaterThan(0);
  });
});

describe('workforce API', () => {
  it('creates specialists, appends variants without losing comments, and creates projects', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-'));
    const h = createHandlers(root);
    await h.createSpecialist({ id: 'drafter', name: 'Drafter', role: 'Writes' });
    const file = path.join(root, 'workforce/specialists/drafter.yaml');
    await fs.writeFile(file, `# keep me\n${await fs.readFile(file, 'utf8')}`);
    await h.addVariant('drafter', { id: 'personal', voice: 'Warm' });
    const text = await fs.readFile(file, 'utf8');
    expect(text).toContain('# keep me');
    expect(parse(text).variants[0]).toMatchObject({ id: 'personal', voice: 'Warm' });
    await expect(h.addVariant('drafter', { id: 'personal' })).rejects.toThrow(/already exists/);
    await expect(h.createSpecialist({ id: 'drafter', name: 'D', role: 'r' })).rejects.toThrow(/already exists/);
    await expect(h.createSpecialist({ id: '../evil', name: 'D', role: 'r' })).rejects.toThrow(/kebab-case/);
    await h.createProject({ id: 'home', name: 'Home', generalist: { name: 'Lead' }, team: [{ template: 'drafter', variant: 'personal' }] });
    expect(parse(await fs.readFile(path.join(root, 'workforce/projects/home.yaml'), 'utf8')).team[0].variant).toBe('personal');
  });
});
