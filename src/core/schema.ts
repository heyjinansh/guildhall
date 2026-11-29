/**
 * Workforce file formats. Everything a fork customises lives in /workforce as
 * YAML and is validated against these schemas.
 */
import { z } from 'zod';

const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'ids must be lowercase kebab-case');

/** What flows along a channel between two agents. */
export const ChannelKind = z.enum([
  'context', // domain knowledge / situational awareness
  'tasks', // work handed down a hierarchy
  'reports', // results handed back up
  'budget', // money allocated
  'costs', // money requested / spent
  'priorities', // what matters most right now
  'updates', // status / news to broadcast
]);
export type ChannelKind = z.infer<typeof ChannelKind>;

const Improvement = z
  .object({
    strategy: z.enum(['none', 'reflect-after-task', 'review-by-lead']).default('reflect-after-task'),
    learnings: z.array(z.string()).default([]),
  })
  .default({});

/**
 * A variant of a specialist: same mechanics (skills, sub-team, tools), but a
 * different voice / context. e.g. a `drafter` specialist with `personal` and
 * `work` variants. Variant learnings stay on the variant; mechanics learnings
 * live on the base specialist and benefit every variant.
 */
export const VariantSchema = z.object({
  id: Id,
  name: z.string().optional(),
  emoji: z.string().optional(),
  color: z.string().optional(),
  description: z.string().default(''),
  /** Tone/style guidance, e.g. "warm, casual, first names". */
  voice: z.string().default(''),
  /** Appended to the base specialist's instructions. */
  instructions: z.string().default(''),
  /** Extra skills on top of the base specialist's. */
  skills: z.array(z.string()).default([]),
  improvement: Improvement,
});
export type Variant = z.infer<typeof VariantSchema>;

/**
 * A specialist template: a reusable, self-improving agent definition.
 * Projects "clone" templates; learnings accrue on the template so every
 * clone benefits.
 */
export const SpecialistSchema = z.object({
  id: Id,
  name: z.string(),
  role: z.string(),
  emoji: z.string().default('🤖'),
  color: z.string().default('#7c8cff'),
  description: z.string().default(''),
  skills: z.array(z.string()).default([]),
  /** Other specialist ids that form this specialist's sub-team. */
  subteam: z.array(Id).default([]),
  /** Optional model hint for the runtime adapter (e.g. a Claude model id). */
  model: z.string().optional(),
  /** Free-form system prompt / operating instructions. */
  instructions: z.string().default(''),
  /** Default voice; variants override it. */
  voice: z.string().default(''),
  improvement: Improvement,
  variants: z.array(VariantSchema).default([]),
});
export type Specialist = z.infer<typeof SpecialistSchema>;

/** A project: one generalist with domain knowledge plus cloned specialists. */
export const ProjectSchema = z.object({
  id: Id,
  name: z.string(),
  summary: z.string().default(''),
  status: z.enum(['planning', 'active', 'paused', 'done']).default('active'),
  color: z.string().default('#3dd6a3'),
  /** The project specification the generalist owns (markdown). */
  spec: z.string().default(''),
  generalist: z.object({
    name: z.string(),
    emoji: z.string().default('🧭'),
    instructions: z.string().default(''),
    /** Paths/URLs to domain knowledge the generalist owns. */
    knowledge: z.array(z.string()).default([]),
    goals: z.array(z.string()).default([]),
  }),
  team: z
    .array(
      z.object({
        /** Specialist template id to clone. */
        template: Id,
        /** Which variant of the specialist to clone (omit for the base). */
        variant: Id.optional(),
        /** Instance id within this project (defaults to the template id). */
        as: Id.optional(),
        /** Display-name override. */
        name: z.string().optional(),
        /** Project-specific instructions layered on top of the template. */
        notes: z.string().optional(),
      }),
    )
    .default([]),
  /**
   * Explicit links between agents. Use `generalist` for the project's
   * generalist, an instance id for a team member, or `parent.child` for a
   * sub-team member. Lead ↔ sub-team links are created automatically.
   */
  channels: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        carries: ChannelKind,
        note: z.string().optional(),
      }),
    )
    .default([]),
});
export type ProjectDef = z.infer<typeof ProjectSchema>;
