/**
 * The Chief of Staff: a built-in specialist that turns a goal ("paint my house")
 * into a proposed workforce: the project's generalist and spec, which existing
 * specialists to reuse, which to copy from the library, and which to create.
 *
 * Pure functions only; the conductor runs the prompt through the user's AI tools.
 */
import { z } from 'zod';
import { ChannelKind, DEFAULT_LIMITS, ProjectDef, Specialist, SpecialistSchema } from './schema';
import { slug } from './starter';

export const CHIEF_OF_STAFF = {
  name: 'Chief of Staff',
  emoji: '🗂️',
  role: 'Plans your workforce: which generalist and specialists a goal needs',
};

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

export const PlanSchema = z.object({
  project: z.object({
    name: z.string().min(1),
    summary: z.string().default(''),
    spec: z.string().default(''),
    goals: z.array(z.string()).default([]),
  }),
  generalist: z.object({ name: z.string().min(1), emoji: z.string().default('🧭') }),
  specialists: z
    .array(
      z.object({
        /** existing: already in your workforce · library: copy from the starter library · new: create from the draft */
        source: z.enum(['existing', 'library', 'new']),
        id: Id,
        variant: Id.optional(),
        reason: z.string().default(''),
        draft: z
          .object({
            name: z.string(),
            role: z.string(),
            emoji: z.string().default('🤖'),
            skills: z.array(z.string()).default([]),
            voice: z.string().default(''),
            instructions: z.string().default(''),
          })
          .optional(),
      }),
    )
    .default([]),
  channels: z.array(z.object({ from: z.string(), to: z.string(), carries: ChannelKind })).default([]),
});
export type Plan = z.infer<typeof PlanSchema>;

export interface CatalogEntry {
  id: string;
  name: string;
  role: string;
  skills: string[];
  variants: string[];
}

export const toCatalog = (specs: Iterable<Specialist>): CatalogEntry[] =>
  [...specs].map((s) => ({ id: s.id, name: s.name, role: s.role, skills: s.skills, variants: s.variants.map((v) => v.id) }));

export function buildPlannerPrompt(goal: string, existing: CatalogEntry[], library: CatalogEntry[]): string {
  return `You are the Chief of Staff in Guildhall, an app where a user runs a team of AI agents.
The user wants to get something done. Propose the workforce for it.

Concepts:
- Each project has exactly one GENERALIST who owns the project's knowledge, spec and goals.
- SPECIALISTS are reusable, skill-based agents. Prefer reusing ones that already exist.
- A VARIANT is a version of a specialist with the same skills but a different voice (e.g. drafter: work vs personal).

The user's goal:
"""
${goal}
"""

Specialists the user ALREADY HAS (source "existing"):
${JSON.stringify(existing)}

Specialists in the STARTER LIBRARY that can be copied (source "library"):
${JSON.stringify(library)}

Rules:
- Use "existing" when one of the user's specialists fits; "library" when a library one fits; otherwise "new" with a draft.
- Only propose specialists the goal really needs (usually 2 to 6). Give each a one-sentence reason.
- ids are lowercase kebab-case. A variant must be one listed for that specialist.
- Channels connect "generalist" and specialist ids; carries is one of: context, tasks, reports, budget, costs, priorities, updates.

Reply with ONLY a JSON object, no prose and no code fences, matching:
{"project":{"name":"","summary":"","spec":"markdown: scope, constraints, budget, timeline","goals":[""]},
 "generalist":{"name":"","emoji":""},
 "specialists":[{"source":"existing|library|new","id":"","variant":"optional","reason":"","draft":{"name":"","role":"","emoji":"","skills":[""],"voice":"","instructions":""}}],
 "channels":[{"from":"","to":"","carries":""}]}
("draft" only for source "new".)`;
}

/** Extract and validate the JSON plan from a model's reply (tolerates code fences and stray prose). */
export function parsePlan(text: string): Plan {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The Chief of Staff did not return a plan. Try rephrasing your goal.');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('The Chief of Staff returned a malformed plan. Try again.');
  }
  const plan = PlanSchema.parse(raw);
  for (const s of plan.specialists) {
    if (s.source === 'new' && !s.draft) throw new Error(`New specialist "${s.id}" is missing its draft.`);
  }
  return plan;
}

/** Turn an accepted plan into files: specialists to create and the project. */
export function planToFiles(
  plan: Plan,
  mine: Map<string, Specialist>,
  library: Map<string, Specialist>,
): { specialists: Specialist[]; project: ProjectDef; warnings: string[] } {
  const warnings: string[] = [];
  const toCreate = new Map<string, Specialist>();
  const addFromLibrary = (id: string) => {
    const s = library.get(id);
    if (!s || mine.has(id) || toCreate.has(id)) return;
    toCreate.set(id, s);
    s.subteam.forEach(addFromLibrary);
  };
  const team: ProjectDef['team'] = [];

  for (const p of plan.specialists) {
    let spec: Specialist | undefined;
    if (p.source === 'existing') {
      spec = mine.get(p.id);
      if (!spec) warnings.push(`"${p.id}" isn't in your workforce; skipped.`);
    } else if (p.source === 'library') {
      spec = library.get(p.id);
      if (spec) addFromLibrary(p.id);
      else warnings.push(`"${p.id}" isn't in the library; skipped.`);
    } else if (p.draft) {
      if (mine.has(p.id) || library.has(p.id)) {
        warnings.push(`"${p.id}" already exists; reusing it instead of creating a duplicate.`);
        spec = mine.get(p.id) ?? library.get(p.id);
        if (!mine.has(p.id)) addFromLibrary(p.id);
      } else {
        spec = SpecialistSchema.parse({ id: p.id, ...p.draft });
        toCreate.set(p.id, spec);
      }
    }
    if (!spec) continue;
    const variant = p.variant && spec.variants.some((v) => v.id === p.variant) ? p.variant : undefined;
    if (p.variant && !variant) warnings.push(`"${p.id}" has no "${p.variant}" variant; using the base.`);
    const as = variant ? `${p.id}-${variant}` : p.id;
    if (!team.some((t) => t.as === as)) team.push({ template: p.id, variant, as });
  }

  const ids = new Set(['generalist', ...team.map((t) => t.as!)]);
  let channels = plan.channels.filter((c) => ids.has(c.from) && ids.has(c.to));
  if (!channels.length) {
    channels = team.flatMap((t) => [
      { from: 'generalist', to: t.as!, carries: 'priorities' as const },
      { from: t.as!, to: 'generalist', carries: 'reports' as const },
    ]);
  }

  const project: ProjectDef = {
    id: slug(plan.project.name),
    kind: 'project',
    name: plan.project.name,
    summary: plan.project.summary,
    status: 'active',
    color: '#3dd6a3',
    spec: plan.project.spec,
    limits: DEFAULT_LIMITS,
    generalist: { name: plan.generalist.name, emoji: plan.generalist.emoji, instructions: '', knowledge: [], goals: plan.project.goals },
    team,
    channels,
  };
  return { specialists: [...toCreate.values()], project, warnings };
}
