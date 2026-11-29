import { describe, expect, it } from 'vitest';
import { SpecialistSchema } from '../schema';
import { buildStarterProject, specialistsToCopy } from '../starter';
import { buildWorkforce } from '../workforce';
import { stringify } from 'yaml';

const lib = new Map(
  [
    { id: 'engineer', name: 'Engineer', role: 'r', subteam: ['safety'] },
    { id: 'safety', name: 'Safety', role: 'r' },
    { id: 'drafter', name: 'Drafter', role: 'r', variants: [{ id: 'work' }] },
  ].map((s) => [s.id, SpecialistSchema.parse(s)]),
);

describe('starter workforce', () => {
  it('copies picked specialists with their sub-teams', () => {
    const ids = specialistsToCopy([{ template: 'engineer' }, { template: 'drafter', variant: 'work' }], lib).map((s) => s.id);
    expect(ids.sort()).toEqual(['drafter', 'engineer', 'safety']);
  });

  it('builds a valid project that resolves against the copied specialists', () => {
    const team = [{ template: 'engineer' }, { template: 'drafter', variant: 'work' }, { template: 'drafter', variant: 'work' }];
    const project = buildStarterProject({
      projectName: 'Harbor Bridge!',
      summary: 's',
      spec: 'spec',
      generalistName: '',
      goals: ['Ship'],
      team,
    });
    expect(project.id).toBe('harbor-bridge');
    expect(project.generalist.name).toBe('Harbor Bridge! Lead');
    expect(project.team.map((t) => t.as)).toEqual(['engineer', 'drafter-work']);
    const specs = specialistsToCopy(team, lib).map((s) => ({ path: s.id, text: stringify(s) }));
    const wf = buildWorkforce(specs, [{ path: 'p', text: stringify(project) }]);
    expect(wf.errors).toEqual([]);
    expect(wf.projects[0].agents.map((a) => a.id)).toEqual(['generalist', 'engineer', 'engineer.safety', 'drafter-work']);
  });
});
