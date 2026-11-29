/**
 * Runs agent tasks for real: resolves the agent from the user's workforce,
 * prepares its project vault, routes the task through the user's AI tools,
 * and broadcasts RuntimeEvents to every connected browser.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildPlannerPrompt, CHIEF_OF_STAFF, parsePlan, Plan, toCatalog } from '../../src/core/planner';
import { PROVIDERS, ProviderId } from '../../src/core/providers';
import type { RuntimeEvent } from '../../src/runtime/types';
import { HttpError } from '../http';
import { loadWorkforceFromDisk } from '../workforceFiles';
import { randomBytes } from 'node:crypto';
import type { Identity } from './actions';
import { explainAttempts, type McpLaunch, type Router } from './router';
import { agentInstructions, ensureVault } from './vault';

const PROVIDER_NAMES = Object.fromEntries(Object.values(PROVIDERS).map((p) => [p.id, p.name])) as Record<ProviderId, string>;

export interface TaskInput {
  projectId: string;
  agentId: string;
  prompt: string;
}

/** How a task ended. */
export interface TaskOutcome {
  ok: boolean;
  text: string;
  /** The AI tool that ran it, when one did. */
  provider?: ProviderId;
}

export class ConductorService {
  private listeners = new Set<(e: RuntimeEvent) => void>();
  private busy = new Set<string>();
  /** Per-run tokens: an agent's MCP calls are attributed to exactly one project/agent. */
  private tokens = new Map<string, Identity>();

  constructor(
    private root: string,
    private router: Router,
    private now: () => number = Date.now,
    /** How to launch the Guildhall MCP server; omit to run agents without Guildhall tools. */
    private mcp?: { command: string; args: string[]; url: () => string },
    /** Extra instructions for an agent (e.g. which connected accounts it may use). */
    private extraInstructions: (who: Identity) => string = () => '',
  ) {}

  /** Is this agent working on something right now? */
  isBusy(projectId: string, agentId: string) {
    return this.busy.has(`${projectId}/${agentId}`);
  }

  /** Who is calling, from a run token (undefined if the token is unknown or expired). */
  identify(token: string | undefined): Identity | undefined {
    return token ? this.tokens.get(token) : undefined;
  }

  private mcpFor(who: Identity): { launch?: McpLaunch; release: () => void } {
    if (!this.mcp) return { release: () => {} };
    const token = randomBytes(24).toString('hex');
    this.tokens.set(token, who);
    return {
      launch: { command: this.mcp.command, args: this.mcp.args, env: { GUILDHALL_URL: this.mcp.url(), GUILDHALL_TOKEN: token } },
      release: () => this.tokens.delete(token),
    };
  }

  subscribe(fn: (e: RuntimeEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Send an event to every connected browser. */
  broadcast(e: RuntimeEvent) {
    this.emit(e);
  }

  private emit(e: RuntimeEvent) {
    for (const l of this.listeners) l(e);
  }

  /**
   * Ask the built-in Chief of Staff to propose a workforce for a goal. Runs in
   * its own folder, with no access to any project vault.
   */
  async plan(goal: string): Promise<{ plan: Plan; provider: ProviderId }> {
    if (!goal?.trim()) throw new HttpError(400, 'describe what you want to get done');
    const mine = loadWorkforceFromDisk(this.root);
    const library = loadWorkforceFromDisk(this.root, 'demo/workforce');
    const cwd = path.join(this.root, '.guildhall', 'chief-of-staff');
    await fs.mkdir(cwd, { recursive: true });
    const result = await this.router.route({
      prompt: buildPlannerPrompt(goal.trim(), toCatalog(mine.specialists.values()), toCatalog(library.specialists.values())),
      cwd,
      agentId: 'chief-of-staff',
      instructions: `You are the ${CHIEF_OF_STAFF.name}. ${CHIEF_OF_STAFF.role}. Reply with JSON only.`,
    });
    if (result.status === 'ok') {
      try {
        return { plan: parsePlan(result.output), provider: result.provider };
      } catch (e) {
        throw new HttpError(502, (e as Error).message);
      }
    }
    if (result.status === 'error') throw new HttpError(502, result.message);
    throw new HttpError(503, `None of your AI tools could run the Chief of Staff:\n${explainAttempts(result.attempts, PROVIDER_NAMES)}`);
  }

  /** Start a task; returns once it has been accepted. Progress arrives as events. */
  async start(input: TaskInput): Promise<{ accepted: true; done: Promise<TaskOutcome> }> {
    const prompt = input.prompt?.trim();
    if (!prompt) throw new HttpError(400, 'prompt is required');
    const wf = loadWorkforceFromDisk(this.root);
    const project = wf.projects.find((p) => p.def.id === input.projectId);
    const agent = project?.agents.find((a) => a.id === input.agentId);
    if (!project || !agent) throw new HttpError(404, `unknown agent ${input.projectId}/${input.agentId}`);
    const key = `${project.def.id}/${agent.id}`;
    if (this.busy.has(key)) throw new HttpError(409, `${agent.name} is already working on a task`);
    this.busy.add(key);

    const ids = { projectId: project.def.id, agentId: agent.id };
    this.emit({ type: 'task', at: this.now(), ...ids, prompt });
    this.emit({ type: 'status', at: this.now(), ...ids, status: 'thinking', activity: 'Picking an AI tool' });

    const tools = this.mcpFor(ids);
    const done = (async (): Promise<TaskOutcome> => {
      try {
        const cwd = await ensureVault(this.root, project);
        const result = await this.router.route(
          {
            prompt,
            cwd,
            ...ids,
            specialistId: agent.templateId ?? undefined,
            instructions: [agentInstructions(project, agent, !!tools.launch), tools.launch ? this.extraInstructions(ids) : ''].filter(Boolean).join('\n\n'),
            mcp: tools.launch,
          },
          (e) => {
            const at = this.now();
            if (e.type === 'attempt') {
              this.emit({ type: 'provider', at, ...ids, provider: e.provider, change: 'using' });
              this.emit({ type: 'status', at, ...ids, status: 'working', activity: `Working on ${PROVIDERS[e.provider].name}` });
            } else if (e.type === 'limited') {
              this.emit({ type: 'provider', at, ...ids, provider: e.provider, change: 'limited', until: e.until, message: e.message });
            } else if (e.type === 'unavailable') {
              this.emit({ type: 'provider', at, ...ids, provider: e.provider, change: 'unavailable', message: e.message });
            } else if (e.type === 'output') {
              this.emit({ type: 'output', at, ...ids, chunk: e.chunk });
            }
          },
        );
        const at = this.now();
        if (result.status === 'ok') {
          this.emit({ type: 'result', at, ...ids, ok: true, text: result.output, provider: result.provider });
          this.emit({ type: 'status', at, ...ids, status: 'idle' });
          return { ok: true, text: result.output, provider: result.provider };
        } else if (result.status === 'error') {
          this.emit({ type: 'result', at, ...ids, ok: false, text: result.message, provider: result.provider });
          this.emit({ type: 'status', at, ...ids, status: 'blocked', activity: 'Task failed' });
          return { ok: false, text: result.message, provider: result.provider };
        } else {
          const text = `None of your AI tools could run this task:\n${explainAttempts(result.attempts, PROVIDER_NAMES)}`;
          this.emit({ type: 'result', at, ...ids, ok: false, text });
          this.emit({ type: 'status', at, ...ids, status: 'blocked', activity: 'Waiting for an AI tool' });
          return { ok: false, text };
        }
      } catch (e) {
        this.emit({ type: 'result', at: this.now(), ...ids, ok: false, text: (e as Error).message });
        this.emit({ type: 'status', at: this.now(), ...ids, status: 'blocked', activity: 'Task failed' });
        return { ok: false, text: (e as Error).message };
      } finally {
        this.busy.delete(key);
        tools.release();
      }
    })();
    return { accepted: true, done };
  }
}
