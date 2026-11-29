import { describe, expect, it } from 'vitest';
import { canRead, relation } from '../access';
import { buildWorkforce } from '../workforce';

const proj = (yaml: string) => ({ path: 'p', text: yaml });
const wf = buildWorkforce(
  [],
  [
    proj(`{ id: bridge, name: Bridge, persona: { name: Work, emoji: 💼 }, limits: { maxDepth: 2 }, generalist: { name: Lead } }`),
    proj(`{ id: launch, name: Launch, parent: bridge, generalist: { name: Event Lead } }`),
    proj(`{ id: catering, name: Catering, parent: launch, generalist: { name: Food } }`),
    proj(`{ id: permits, name: Permits, parent: bridge, generalist: { name: Permits } }`),
    proj(`{ id: home, name: Home, persona: { name: Personal, emoji: 🏠 }, generalist: { name: Chief } }`),
  ],
);
const byId = (id: string) => wf.projects.find((p) => p.def.id === id)!;

describe('project tree', () => {
  it('links sub-projects and inherits persona and limits from the top', () => {
    expect(wf.errors).toEqual([]);
    expect(byId('catering').tree).toMatchObject({ parentId: 'launch', rootId: 'bridge', depth: 2, persona: { name: 'Work' }, limits: { maxDepth: 2, maxAgents: 8 } });
    expect(byId('bridge').tree.childIds.sort()).toEqual(['launch', 'permits']);
    expect(byId('home').tree.persona?.name).toBe('Personal');
  });

  it('reports unknown parents, cycles and limit breaches', () => {
    const bad = buildWorkforce([], [
      proj(`{ id: a, name: A, parent: ghost, generalist: { name: G } }`),
      proj(`{ id: b, name: B, parent: c, generalist: { name: G } }`),
      proj(`{ id: c, name: C, parent: b, generalist: { name: G } }`),
      proj(`{ id: r, name: R, limits: { maxDepth: 0 }, generalist: { name: G } }`),
      proj(`{ id: s, name: S, parent: r, generalist: { name: G } }`),
    ]);
    const msg = bad.errors.join('\n');
    expect(msg).toMatch(/a: unknown parent project "ghost"/);
    expect(msg).toMatch(/cycle/);
    expect(msg).toMatch(/s: deeper than the limit of 0/);
  });
});

describe('vault access', () => {
  it('lets a project read itself, its ancestors and its descendants', () => {
    expect(relation(wf, 'catering', 'bridge')).toBe('ancestor');
    expect(relation(wf, 'bridge', 'catering')).toBe('descendant');
    expect(canRead(wf, 'catering', 'bridge').allowed).toBe(true);
    expect(canRead(wf, 'bridge', 'catering').allowed).toBe(true);
  });

  it('requires approval between siblings and across personas', () => {
    expect(canRead(wf, 'launch', 'permits')).toMatchObject({ allowed: false, needsApproval: true });
    expect(canRead(wf, 'home', 'bridge')).toMatchObject({ allowed: false, needsApproval: true });
  });

  it('honours standing grants', () => {
    const grants = [{ kind: 'read' as const, from: 'home', target: 'bridge', grantedAt: '' }];
    expect(canRead(wf, 'home', 'bridge', grants).allowed).toBe(true);
    expect(canRead(wf, 'bridge', 'home', grants).allowed).toBe(false); // grants are one-way
  });
});
