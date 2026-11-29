/**
 * Runs agent tasks for real: resolves the agent from the user's workforce,
 * prepares its project vault, routes the task through the user's AI tools,
 * and broadcasts RuntimeEvents to every connected browser.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildPlannerPrompt, CHIEF_OF_STAFF, parsePlan, Plan, toCatalog } from '../../src/core/planner';
import { PROVIDERS, ProviderId } from '../../src/core/providers';
import type { RuntimeEvent, Step } from '../../src/runtime/types';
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
  /** Who is asking: "user" (default), "chief-of-staff", or an agent as "project/agent". */
  from?: string;
  /** Conversation this belongs to (default: your direct chat with the agent). */
  thread?: string;
  /** false when the message was already recorded (e.g. a group-chat post). */
  record?: boolean;
}

/** Where conversations are kept (the database). */
export interface ThreadStore {
  addMessage(m: { thread: string; projectId: string | null; from: string; to: string[]; kind: 'message' | 'task' | 'result' | 'error'; text: string; steps?: Step[] }): unknown;
  thread(thread: string, limit?: number): { from: string; text: string; kind: string }[];
}

export const dmThread = (projectId: string, agentId: string) => `dm:${projectId}/${agentId}`;
export const groupThread = (projectId: string) => `group:${projectId}`;
const CONTEXT_MESSAGES = 12;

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

  private threads?: ThreadStore;

  /** Record conversations (and give agents their recent history) from now on. */
  attachThreads(t: ThreadStore) {
    this.threads = t;
  }

  /** Is this agent working on something right now? */
  isBusy(projectId: string, agentId: string) {
    return this.busy.has(`${projectId}/${agentId}`);
  }

  /** Who is calling, from a run token (undefined if the token is unknown or expired). */
  identify(token: string | undefined): Identity | undefined {
    return token ? this.tokens.get(token) : undefined;
  }

  /** Launch details for the Guildhall MCP server, tied to one identity by a run token. */
  mcpFor(who: Identity): { launch?: McpLaunch; release: () => void } {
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
    const from = input.from ?? 'user';
    const thread = input.thread ?? dmThread(project.def.id, agent.id);
    const names = new Map<string, string>(wf.projects.flatMap((p) => p.agents.map((a): [string, string] => [`${p.def.id}/${a.id}`, a.name])));
    const nameOf = (k: string) => (k === 'user' ? 'You (the user)' : k === 'chief-of-staff' ? 'Chief of Staff' : (names.get(k) ?? k));
    // The conversation so far, so agents remember what was said in this thread.
    const past = this.threads?.thread(thread, CONTEXT_MESSAGES + 1) ?? [];
    if (input.record === false && past.length) past.pop(); // the new message is already the last one
    const history = past.slice(-CONTEXT_MESSAGES).map((m) => `${nameOf(m.from)}: ${m.text.length > 1500 ? `${m.text.slice(0, 1500)}…` : m.text}`);
    if (input.record !== false) {
      this.threads?.addMessage({ thread, projectId: project.def.id, from, to: [key], kind: from === 'user' ? 'message' : 'task', text: prompt });
    }
    const fullPrompt = history.length
      ? `Conversation so far:\n\n${history.join('\n\n')}\n\n---\n\nNew message from ${nameOf(from)}:\n\n${prompt}`
      : from === 'user'
        ? prompt
        : `From ${nameOf(from)}:\n\n${prompt}`;
    const reply = (ok: boolean, text: string, steps?: Step[]) =>
      this.threads?.addMessage({ thread, projectId: project.def.id, from: key, to: [from], kind: ok ? 'result' : 'error', text, steps });
    this.emit({ type: 'task', at: this.now(), ...ids, prompt });
    this.emit({ type: 'status', at: this.now(), ...ids, status: 'thinking', activity: 'Picking an AI tool' });

    const tools = this.mcpFor(ids);
    const done = (async (): Promise<TaskOutcome> => {
      try {
        const cwd = await ensureVault(this.root, project);
        const result = await this.router.route(
          {
            prompt: fullPrompt,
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
            } else if (e.type === 'step') {
              this.emit({ type: 'step', at, ...ids, update: e.update });
              const st = e.update.step;
              if (st.kind === 'tool' && st.title) this.emit({ type: 'status', at, ...ids, status: 'working', activity: `Using ${st.title}` });
            }
          },
        );
        const at = this.now();
        if (result.status === 'ok') {
          this.emit({ type: 'result', at, ...ids, ok: true, text: result.output, provider: result.provider });
          this.emit({ type: 'status', at, ...ids, status: 'idle' });
          reply(true, result.output, result.steps);
          return { ok: true, text: result.output, provider: result.provider };
        } else if (result.status === 'error') {
          this.emit({ type: 'result', at, ...ids, ok: false, text: result.message, provider: result.provider });
          this.emit({ type: 'status', at, ...ids, status: 'blocked', activity: 'Task failed' });
          reply(false, result.message);
          return { ok: false, text: result.message, provider: result.provider };
        } else {
          const text = `None of your AI tools could run this task:\n${explainAttempts(result.attempts, PROVIDER_NAMES)}`;
          this.emit({ type: 'result', at, ...ids, ok: false, text });
          this.emit({ type: 'status', at, ...ids, status: 'blocked', activity: 'Waiting for an AI tool' });
          reply(false, text);
          return { ok: false, text };
        }
      } catch (e) {
        this.emit({ type: 'result', at: this.now(), ...ids, ok: false, text: (e as Error).message });
        this.emit({ type: 'status', at: this.now(), ...ids, status: 'blocked', activity: 'Task failed' });
        reply(false, (e as Error).message);
        return { ok: false, text: (e as Error).message };
      } finally {
        this.busy.delete(key);
        tools.release();
      }
    })();
    return { accepted: true, done };
  }
}
