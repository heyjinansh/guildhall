/**
 * What agents can do to the workforce, with the guardrails the user agreed:
 * - generalists may hire replicas of existing specialists and create
 *   sub-projects on their own, within the limits (depth, agents per project);
 * - a brand-new kind of specialist always needs the user's approval;
 * - reading another project tree's vault needs approval (or a standing grant).
 * Every change is written to workforce/ YAML, so it can be reviewed or reverted with git.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { canRead } from '../../src/core/access';
import { ProjectSchema, Specialist, SpecialistSchema } from '../../src/core/schema';
import { slug } from '../../src/core/starter';
import type { ResolvedProject, Workforce } from '../../src/core/workforce';
import { loadWorkforceFromDisk } from '../workforceFiles';
import type { Approvals } from './approvals';
import { vaultDir } from './vault';

export interface Identity {
  projectId: string;
  agentId: string;
}

export class ActionError extends Error {}

/** Result returned to the agent: plain text it can act on. */
export type ActionResult = { ok: true; message: string; data?: unknown } | { ok: false; message: string; approvalId?: string };

export interface ActionDeps {
  root: string;
  approvals: Approvals;
  /** Start a task for an agent (the conductor service). */
  startTask: (t: { projectId: string; agentId: string; prompt: string; from?: string; thread?: string }) => Promise<unknown>;
  now?: () => Date;
}

const MAX_VAULT_FILE = 200_000;

export class Actions {
  constructor(private d: ActionDeps) {}

  private wf(): Workforce {
    return loadWorkforceFromDisk(this.d.root);
  }

  private library(): Workforce {
    return loadWorkforceFromDisk(this.d.root, 'demo/workforce');
  }

  private me(wf: Workforce, who: Identity) {
    const project = wf.projects.find((p) => p.def.id === who.projectId);
    const agent = project?.agents.find((a) => a.id === who.agentId);
    if (!project || !agent) throw new ActionError(`unknown agent ${who.projectId}/${who.agentId}`);
    return { project, agent };
  }

  private requireGeneralist(wf: Workforce, who: Identity) {
    const me = this.me(wf, who);
    if (me.agent.kind !== 'generalist') throw new ActionError('Only a project generalist can do this. Ask your generalist.');
    return me;
  }

  /** Specialists available to hire: yours and the starter library. */
  listSpecialists(): ActionResult {
    const mine = [...this.wf().specialists.values()];
    const lib = [...this.library().specialists.values()].filter((s) => !mine.some((m) => m.id === s.id));
    const fmt = (s: Specialist, source: string) => ({ id: s.id, name: s.name, role: s.role, skills: s.skills, variants: s.variants.map((v) => v.id), source });
    return { ok: true, message: `${mine.length + lib.length} specialists available`, data: [...mine.map((s) => fmt(s, 'yours')), ...lib.map((s) => fmt(s, 'library'))] };
  }

  /** Overview of the caller's project: team, sub-projects, parent. */
  describeProject(who: Identity): ActionResult {
    const wf = this.wf();
    const { project } = this.me(wf, who);
    const sub = (id: string) => wf.projects.find((p) => p.def.id === id)!;
    return {
      ok: true,
      message: `${project.def.name}: ${project.agents.length} agents, ${project.tree.childIds.length} sub-projects`,
      data: {
        id: project.def.id,
        parent: project.tree.parentId,
        depth: project.tree.depth,
        limits: project.tree.limits,
        team: project.agents.map((a) => ({ id: a.id, name: a.name, role: a.role, kind: a.kind })),
        subProjects: project.tree.childIds.map((id) => ({ id, name: sub(id).def.name, generalist: sub(id).def.generalist.name })),
      },
    };
  }

  /** Hire a replica of an existing specialist into the caller's project. */
  async hireSpecialist(who: Identity, a: { template: string; variant?: string; as?: string; notes?: string }): Promise<ActionResult> {
    const wf = this.wf();
    const { project } = this.requireGeneralist(wf, who);
    let spec = wf.specialists.get(a.template);
    const toCopy: Specialist[] = [];
    if (!spec) {
      const lib = this.library().specialists;
      spec = lib.get(a.template);
      if (!spec) {
        return { ok: false, message: `There is no "${a.template}" specialist. To create a new kind of specialist, use propose_specialist; the user must approve it.` };
      }
      // Copy it (and its sub-team) from the library into the user's workforce.
      const visit = (id: string) => {
        const s = lib.get(id);
        if (!s || wf.specialists.has(id) || toCopy.some((x) => x.id === id)) return;
        toCopy.push(s);
        s.subteam.forEach(visit);
      };
      visit(a.template);
    }
    if (a.variant && !spec.variants.some((v) => v.id === a.variant)) {
      return { ok: false, message: `"${a.template}" has no "${a.variant}" variant. Available: ${spec.variants.map((v) => v.id).join(', ') || 'none'}.` };
    }
    const as = slug(a.as ?? (a.variant ? `${a.template}-${a.variant}` : a.template));
    if (project.agents.some((x) => x.id === as)) return { ok: false, message: `This project already has an agent "${as}". Pick another id with \`as\`.` };
    const adds = 1 + countSubteam(spec.id, new Map([...wf.specialists, ...toCopy.map((s) => [s.id, s] as const)]));
    const limit = project.tree.limits.maxAgents;
    if (project.agents.length + adds > limit) {
      return { ok: false, message: `Hiring would bring ${project.def.name} to ${project.agents.length + adds} agents; the limit is ${limit}. Consider a sub-project instead.` };
    }

    for (const s of toCopy) await this.writeSpecialist(s);
    await this.editProject(project, (doc) => {
      const entry: Record<string, unknown> = { template: spec!.id, as, hiredBy: who.agentId, hiredAt: (this.d.now?.() ?? new Date()).toISOString() };
      if (a.variant) entry.variant = a.variant;
      if (a.notes) entry.notes = a.notes;
      addToSeq(doc, 'team', entry);
      addToSeq(doc, 'channels', { from: 'generalist', to: as, carries: 'priorities' });
      addToSeq(doc, 'channels', { from: as, to: 'generalist', carries: 'reports' });
    });
    return { ok: true, message: `Hired ${spec.name}${a.variant ? ` (${a.variant})` : ''} as "${as}" in ${project.def.name}. Use delegate_task to give it work.`, data: { agentId: as } };
  }

  /** Ask the user to approve a brand-new kind of specialist. */
  proposeSpecialist(
    who: Identity,
    a: { id: string; name: string; role: string; skills?: string[]; instructions?: string; voice?: string; emoji?: string; reason: string; hire?: boolean },
  ): ActionResult {
    const wf = this.wf();
    this.requireGeneralist(wf, who);
    const id = slug(a.id || a.name);
    if (wf.specialists.has(id) || this.library().specialists.has(id)) {
      return { ok: false, message: `"${id}" already exists; hire it with hire_specialist instead.` };
    }
    const draft = SpecialistSchema.parse({ id, name: a.name, role: a.role, skills: a.skills ?? [], instructions: a.instructions ?? '', voice: a.voice ?? '', emoji: a.emoji ?? '🤖' });
    const req = this.d.approvals.request({
      kind: 'new-specialist',
      ...who,
      summary: `Create a new specialist: ${draft.name} (${draft.role})`,
      reason: a.reason,
      payload: { specialist: draft, hire: a.hire !== false },
    });
    return { ok: false, message: `Waiting for the user to approve the new "${draft.name}" specialist (request ${req.id}). Continue with other work; you'll be able to hire it once approved.`, approvalId: req.id };
  }

  /** Carry out an approved new-specialist request. */
  async applyApprovedSpecialist(payload: { specialist: Specialist; hire: boolean }, who: Identity): Promise<void> {
    await this.writeSpecialist(payload.specialist);
    if (payload.hire) await this.hireSpecialist(who, { template: payload.specialist.id });
  }

  /** Create a sub-project under the caller's project, run by its own generalist. */
  async createSubproject(who: Identity, a: { name: string; summary?: string; spec?: string; goals?: string[]; generalistName?: string; emoji?: string }): Promise<ActionResult> {
    const wf = this.wf();
    const { project } = this.requireGeneralist(wf, who);
    const depth = project.tree.depth + 1;
    if (depth > project.tree.limits.maxDepth) {
      return { ok: false, message: `Sub-projects can only go ${project.tree.limits.maxDepth} levels deep; ${project.def.name} is already at level ${project.tree.depth}.` };
    }
    const id = slug(a.name);
    if (wf.projects.some((p) => p.def.id === id)) return { ok: false, message: `A project "${id}" already exists. Choose another name.` };
    const def = ProjectSchema.parse({
      id,
      name: a.name,
      summary: a.summary ?? '',
      spec: a.spec ?? '',
      parent: project.def.id,
      color: project.def.color,
      generalist: { name: a.generalistName || `${a.name} Lead`, emoji: a.emoji ?? '🧭', goals: a.goals ?? [] },
    });
    const { limits: _l, persona: _p, ...rest } = def; // inherited from the top-level project
    await this.writeYaml(path.join('projects', `${id}.yaml`), rest, `# Sub-project of ${project.def.name}, created by its generalist on ${(this.d.now?.() ?? new Date()).toISOString().slice(0, 10)}.\n`);
    return { ok: true, message: `Created sub-project "${def.name}" (${id}) run by ${def.generalist.name}. Use delegate_task with agent "generalist" and project "${id}" to brief it.`, data: { projectId: id } };
  }

  /** Give a task to an agent in this project, or to the generalist of a direct sub-project. */
  async delegateTask(who: Identity, a: { agent: string; prompt: string; project?: string }): Promise<ActionResult> {
    const wf = this.wf();
    const { project, agent: me } = this.me(wf, who);
    const targetProjectId = a.project ?? project.def.id;
    if (targetProjectId !== project.def.id) {
      if (!project.tree.childIds.includes(targetProjectId) || a.agent !== 'generalist') {
        return { ok: false, message: 'You can delegate to agents in your own project, or to the generalist of one of your direct sub-projects.' };
      }
    } else if (me.kind !== 'generalist' && !project.agents.some((x) => x.parentId === me.id && x.id === a.agent)) {
      return { ok: false, message: 'Specialists can only delegate to their own sub-team. Ask your generalist for anything else.' };
    }
    const target = wf.projects.find((p) => p.def.id === targetProjectId)?.agents.find((x) => x.id === a.agent);
    if (!target) return { ok: false, message: `No agent "${a.agent}" in ${targetProjectId}.` };
    try {
      // Hand-offs happen in the project's group chat, so the user can see who asked whom for what.
      await this.d.startTask({ projectId: targetProjectId, agentId: a.agent, prompt: a.prompt, from: `${who.projectId}/${who.agentId}`, thread: `group:${targetProjectId}` });
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    return { ok: true, message: `Task sent to ${target.name}. Its reply will appear in the project's group chat.` };
  }

  /** Read a file from a project's vault, subject to the access rules. */
  async readVault(who: Identity, a: { project: string; path?: string; reason?: string }): Promise<ActionResult> {
    const wf = this.wf();
    this.me(wf, who);
    const target = wf.projects.find((p) => p.def.id === a.project);
    if (!target) return { ok: false, message: `No project "${a.project}".` };
    const decision = canRead(wf, who.projectId, a.project, this.d.approvals.grants());
    if (!decision.allowed && !this.d.approvals.consumeRead(who.projectId, a.project)) {
      const req = this.d.approvals.request({
        kind: 'read',
        ...who,
        target: a.project,
        summary: `${wf.projects.find((p) => p.def.id === who.projectId)?.def.name} wants to read the ${target.def.name} vault`,
        reason: a.reason,
      });
      return { ok: false, message: `${target.def.name} is outside your project tree. The user has been asked to approve (request ${req.id}). Don't guess its contents; continue once approved.`, approvalId: req.id };
    }
    const dir = vaultDir(this.d.root, a.project);
    const rel = path.normalize(a.path ?? 'AGENTS.md').replace(/^(\.\.(\/|\\|$))+/, '');
    const file = path.join(dir, rel);
    if (!file.startsWith(dir + path.sep)) return { ok: false, message: 'That path is outside the vault.' };
    try {
      const stat = await fs.stat(file);
      if (stat.isDirectory()) return { ok: true, message: `Files in ${rel}`, data: await fs.readdir(file) };
      const text = await fs.readFile(file, 'utf8');
      return { ok: true, message: `${target.def.name}/${rel}`, data: text.slice(0, MAX_VAULT_FILE) };
    } catch {
      return { ok: false, message: `${rel} doesn't exist in the ${target.def.name} vault yet.` };
    }
  }

  // ---- file helpers ----

  private async writeSpecialist(s: Specialist) {
    const file = path.join(this.d.root, 'workforce', 'specialists', `${s.id}.yaml`);
    try {
      await fs.access(file);
      return; // already there
    } catch {
      await this.writeYaml(path.join('specialists', `${s.id}.yaml`), s);
    }
  }

  private async writeYaml(rel: string, data: unknown, header = '') {
    const file = path.join(this.d.root, 'workforce', rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, header + stringify(JSON.parse(JSON.stringify(data)), { lineWidth: 100 }));
  }

  private async editProject(project: ResolvedProject, edit: (doc: ReturnType<typeof parseDocument>) => void) {
    const dir = path.join(this.d.root, 'workforce', 'projects');
    for (const f of await fs.readdir(dir)) {
      if (!/\.ya?ml$/.test(f)) continue;
      const file = path.join(dir, f);
      const doc = parseDocument(await fs.readFile(file, 'utf8'));
      if (doc.get('id') !== project.def.id) continue;
      edit(doc);
      await fs.writeFile(file, doc.toString({ lineWidth: 100 }));
      return;
    }
    throw new ActionError(`could not find the file for project ${project.def.id}`);
  }
}

function addToSeq(doc: ReturnType<typeof parseDocument>, key: string, value: unknown) {
  if (!doc.has(key)) doc.set(key, doc.createNode([]));
  const seq = doc.get(key) as { add?: (n: unknown) => void; flow?: boolean };
  if (seq && typeof seq.add === 'function') {
    seq.flow = false;
    seq.add(doc.createNode(value));
  }
}

function countSubteam(id: string, specs: Map<string, Specialist>, seen = new Set<string>()): number {
  const s = specs.get(id);
  if (!s) return 0;
  let n = 0;
  for (const sub of s.subteam) {
    if (seen.has(sub)) continue;
    seen.add(sub);
    n += 1 + countSubteam(sub, specs, seen);
  }
  return n;
}

