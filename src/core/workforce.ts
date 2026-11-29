/**
 * Resolves raw workforce files into a graph the UI and runtimes consume:
 * projects → agent instances (generalist + cloned specialists + sub-teams)
 * and the channels between them.
 */
import { parse } from 'yaml';
import { ZodError } from 'zod';
import { ChannelKind, ProjectDef, ProjectSchema, Specialist, SpecialistSchema } from './schema';

export const GENERALIST_ID = 'generalist';

export interface AgentInstance {
  /** Unique within its project. Sub-team members are `parent.child`. */
  id: string;
  projectId: string;
  kind: 'generalist' | 'specialist';
  /** Specialist template this instance was cloned from (null for generalists). */
  templateId: string | null;
  /** Variant of the template, if any. */
  variantId: string | null;
  name: string;
  role: string;
  emoji: string;
  color: string;
  skills: string[];
  voice: string;
  instructions: string;
  parentId: string | null;
  depth: number;
  notes?: string;
}

export interface Channel {
  id: string;
  from: string;
  to: string;
  carries: ChannelKind;
  note?: string;
  /** True for lead ↔ sub-team links generated automatically. */
  implicit: boolean;
}

export interface ResolvedProject {
  def: ProjectDef;
  agents: AgentInstance[];
  channels: Channel[];
  /** Position in the project tree. */
  tree: {
    parentId: string | null;
    rootId: string;
    depth: number;
    childIds: string[];
    /** Persona inherited from the top-level project. */
    persona?: ProjectDef['persona'];
    /** Limits inherited from the top-level project. */
    limits: ProjectDef['limits'];
  };
}

export interface Workforce {
  specialists: Map<string, Specialist>;
  projects: ResolvedProject[];
  /** Human-readable problems; the app still renders what it can. */
  errors: string[];
}

export interface SourceFile {
  path: string;
  text: string;
}

function formatError(path: string, err: unknown): string {
  if (err instanceof ZodError) {
    return err.issues.map((i) => `${path}: ${i.path.join('.') || '(root)'} — ${i.message}`).join('\n');
  }
  return `${path}: ${err instanceof Error ? err.message : String(err)}`;
}

export function buildWorkforce(specialistFiles: SourceFile[], projectFiles: SourceFile[]): Workforce {
  const errors: string[] = [];
  const specialists = new Map<string, Specialist>();

  for (const f of specialistFiles) {
    try {
      const s = SpecialistSchema.parse(parse(f.text));
      if (specialists.has(s.id)) errors.push(`${f.path}: duplicate specialist id "${s.id}"`);
      const vids = s.variants.map((v) => v.id);
      if (new Set(vids).size !== vids.length) errors.push(`${f.path}: duplicate variant ids`);
      specialists.set(s.id, s);
    } catch (e) {
      errors.push(formatError(f.path, e));
    }
  }

  const projects: ResolvedProject[] = [];
  for (const f of projectFiles) {
    try {
      const def = ProjectSchema.parse(parse(f.text));
      projects.push(resolveProject(def, specialists, (m) => errors.push(`${f.path}: ${m}`)));
    } catch (e) {
      errors.push(formatError(f.path, e));
    }
  }
  projects.sort((a, b) => a.def.name.localeCompare(b.def.name));
  resolveTree(projects, (m) => errors.push(m));

  return { specialists, projects, errors };
}

function resolveProject(
  def: ProjectDef,
  specialists: Map<string, Specialist>,
  report: (msg: string) => void,
): ResolvedProject {
  const agents: AgentInstance[] = [
    {
      id: GENERALIST_ID,
      projectId: def.id,
      kind: 'generalist',
      templateId: null,
      variantId: null,
      name: def.generalist.name,
      role: def.generalist.role ?? (def.kind === 'agent' ? def.name : 'Project generalist'),
      emoji: def.generalist.emoji,
      color: def.color,
      skills: [],
      voice: '',
      instructions: def.generalist.instructions,
      parentId: null,
      depth: 0,
    },
  ];
  const channels: Channel[] = [];
  let n = 0;
  const link = (from: string, to: string, carries: ChannelKind, implicit: boolean, note?: string) =>
    channels.push({ id: `c${n++}`, from, to, carries, implicit, note });

  const clone = (
    templateId: string,
    id: string,
    parentId: string | null,
    depth: number,
    seen: Set<string>,
    opts: { variant?: string; name?: string; notes?: string } = {},
  ) => {
    const t = specialists.get(templateId);
    if (!t) {
      report(`unknown specialist template "${templateId}"`);
      return;
    }
    const v = opts.variant ? t.variants.find((x) => x.id === opts.variant) : undefined;
    if (opts.variant && !v) report(`specialist "${templateId}" has no variant "${opts.variant}" — using base`);
    agents.push({
      id,
      projectId: def.id,
      kind: 'specialist',
      templateId,
      variantId: v?.id ?? null,
      name: opts.name ?? v?.name ?? (v ? `${t.name} (${v.id})` : t.name),
      role: t.role,
      emoji: v?.emoji ?? t.emoji,
      color: v?.color ?? t.color,
      skills: [...t.skills, ...(v?.skills ?? [])],
      voice: v?.voice || t.voice,
      instructions: [t.instructions, v?.instructions, opts.notes].filter(Boolean).join('\n\n'),
      parentId,
      depth,
      notes: opts.notes,
    });
    if (parentId && parentId !== GENERALIST_ID) {
      link(parentId, id, 'tasks', true);
      link(id, parentId, 'reports', true);
    }
    for (const sub of t.subteam) {
      if (seen.has(sub)) {
        report(`sub-team cycle through "${sub}" — skipped`);
        continue;
      }
      clone(sub, `${id}.${sub}`, id, depth + 1, new Set([...seen, sub]));
    }
  };

  for (const member of def.team) {
    const id = member.as ?? member.template;
    if (agents.some((a) => a.id === id)) {
      report(`duplicate team instance id "${id}" — use \`as:\` to disambiguate`);
      continue;
    }
    clone(member.template, id, GENERALIST_ID, 1, new Set([member.template]), {
      variant: member.variant,
      name: member.name,
      notes: member.notes,
    });
  }

  const ids = new Set(agents.map((a) => a.id));
  for (const c of def.channels) {
    const missing = [c.from, c.to].filter((x) => !ids.has(x));
    if (missing.length) {
      report(`channel ${c.from} → ${c.to}: unknown agent ${missing.map((m) => `"${m}"`).join(', ')}`);
      continue;
    }
    link(c.from, c.to, c.carries, false, c.note);
  }

  return {
    def,
    agents,
    channels,
    tree: { parentId: def.parent ?? null, rootId: def.id, depth: 0, childIds: [], persona: def.persona, limits: def.limits },
  };
}

/** Link sub-projects to parents; inherit persona and limits from the top-level project. */
function resolveTree(projects: ResolvedProject[], report: (msg: string) => void) {
  const byId = new Map(projects.map((p) => [p.def.id, p]));
  for (const p of projects) {
    if (p.tree.parentId && !byId.has(p.tree.parentId)) {
      report(`${p.def.id}: unknown parent project "${p.tree.parentId}"; treated as top-level`);
      p.tree.parentId = null;
    }
  }
  for (const p of projects) {
    const seen = new Set<string>([p.def.id]);
    let cur = p;
    let depth = 0;
    while (cur.tree.parentId) {
      const parent = byId.get(cur.tree.parentId)!;
      if (seen.has(parent.def.id)) {
        report(`${p.def.id}: parent cycle detected; treated as top-level`);
        p.tree.parentId = null;
        cur = p;
        depth = 0;
        break;
      }
      seen.add(parent.def.id);
      cur = parent;
      depth++;
    }
    p.tree.rootId = cur.def.id;
    p.tree.depth = depth;
    p.tree.persona = cur.def.persona;
    p.tree.limits = cur.def.limits;
  }
  for (const p of projects) {
    if (p.tree.parentId) byId.get(p.tree.parentId)!.tree.childIds.push(p.def.id);
    if (p.tree.depth > p.tree.limits.maxDepth) report(`${p.def.id}: deeper than the limit of ${p.tree.limits.maxDepth} sub-project levels`);
    if (p.agents.length > p.tree.limits.maxAgents) report(`${p.def.id}: ${p.agents.length} agents exceeds the limit of ${p.tree.limits.maxAgents}`);
  }
}

/** How many projects each specialist template is cloned into. */
export function cloneCounts(wf: Workforce): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of wf.projects) {
    const used = new Set(p.agents.map((a) => a.templateId).filter((x): x is string => !!x));
    for (const t of used) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return counts;
}
