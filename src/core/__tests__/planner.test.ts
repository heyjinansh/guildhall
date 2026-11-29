import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { buildPlannerPrompt, parsePlan, planToFiles, toCatalog } from '../planner';
import { SpecialistSchema } from '../schema';
import { buildWorkforce } from '../workforce';

const spec = (o: object) => SpecialistSchema.parse(o);
const mine = new Map([['drafter', spec({ id: 'drafter', name: 'Drafter', role: 'Writes', variants: [{ id: 'personal' }] })]]);
const library = new Map([
  ['financier', spec({ id: 'financier', name: 'Financier', role: 'Budgets' })],
  ['structural-engineer', spec({ id: 'structural-engineer', name: 'Engineer', role: 'r', subteam: ['safety-engineer'] })],
  ['safety-engineer', spec({ id: 'safety-engineer', name: 'Safety', role: 'r' })],
]);

const reply = `Sure! Here's the plan:
\`\`\`json
{"project":{"name":"Paint the house","summary":"Repaint exterior","spec":"Exterior, 2 storeys, budget $8k","goals":["Done by June"]},
 "generalist":{"name":"House Lead","emoji":"🏠"},
 "specialists":[
  {"source":"library","id":"financier","reason":"Tracks the $8k budget"},
  {"source":"existing","id":"drafter","variant":"personal","reason":"Messages contractors"},
  {"source":"new","id":"painting-planner","reason":"Plans prep, colours and schedule",
   "draft":{"name":"Painting Planner","role":"Plans painting jobs","emoji":"🎨","skills":["colour-matching","scheduling"]}}],
 "channels":[{"from":"generalist","to":"financier","carries":"budget"},{"from":"ghost","to":"financier","carries":"tasks"}]}
\`\`\``;

describe('chief of staff planner', () => {
  it('builds a prompt with the goal and both catalogs', () => {
    const p = buildPlannerPrompt('paint my house', toCatalog(mine.values()), toCatalog(library.values()));
    expect(p).toContain('paint my house');
    expect(p).toContain('"id":"drafter"');
    expect(p).toContain('"variants":["personal"]');
    expect(p).toContain('"id":"financier"');
  });

  it('parses a plan wrapped in prose and code fences', () => {
    const plan = parsePlan(reply);
    expect(plan.project.name).toBe('Paint the house');
    expect(plan.specialists.map((s) => s.source)).toEqual(['library', 'existing', 'new']);
  });

  it('rejects replies without a usable plan', () => {
    expect(() => parsePlan('I could not do that')).toThrow(/did not return a plan/);
    expect(() => parsePlan('{"project": {}}')).toThrow();
  });

  it('turns a plan into valid files, reusing what exists and dropping bad channels', () => {
    const { specialists, project, warnings } = planToFiles(parsePlan(reply), mine, library);
    expect(specialists.map((s) => s.id).sort()).toEqual(['financier', 'painting-planner']);
    expect(project.team.map((t) => t.as)).toEqual(['financier', 'drafter-personal', 'painting-planner']);
    expect(project.channels).toEqual([{ from: 'generalist', to: 'financier', carries: 'budget' }]);
    expect(warnings).toEqual([]);

    const files = [...mine.values(), ...specialists].map((s) => ({ path: s.id, text: stringify(s) }));
    const wf = buildWorkforce(files, [{ path: 'p', text: stringify(project) }]);
    expect(wf.errors).toEqual([]);
  });

  it('copies library sub-teams and warns about unknown or duplicate specialists', () => {
    const plan = parsePlan(JSON.stringify({
      project: { name: 'Bridge' },
      generalist: { name: 'Lead' },
      specialists: [
        { source: 'library', id: 'structural-engineer' },
        { source: 'existing', id: 'nobody' },
        { source: 'new', id: 'drafter', draft: { name: 'Dup', role: 'r' } },
      ],
    }));
    const { specialists, warnings, project } = planToFiles(plan, mine, library);
    expect(specialists.map((s) => s.id).sort()).toEqual(['safety-engineer', 'structural-engineer']);
    expect(warnings.join(' ')).toMatch(/"nobody" isn't in your workforce[\s\S]*"drafter" already exists/);
    expect(project.channels.length).toBe(4); // default wiring when none valid
  });
});
