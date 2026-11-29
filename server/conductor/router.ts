/**
 * Routes a task to the user's first available provider, in their preference
 * order, and fails over when a provider runs out of usage.
 */
import type { Step, StepUpdate } from './streamJson';
import { normaliseOrder, ProviderId, ProviderPrefs } from '../../src/core/providers';
import type { Ledger } from './ledger';
import { isLimitMessage, isUnavailableMessage, parseResetTime } from './limits';

export interface TaskRequest {
  prompt: string;
  /** Working directory for the CLI (e.g. the project's folder). */
  cwd?: string;
  projectId?: string;
  agentId?: string;
  /** Specialist template id, for per-specialist provider overrides. */
  specialistId?: string;
  /** System-level instructions: the agent's role, voice and memory pointers. */
  instructions?: string;
  /** The Guildhall MCP server to give the CLI for this run (lets agents hire, delegate, read vaults). */
  mcp?: McpLaunch;
}

export interface McpLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** What an adapter reports back after running a task. */
export type AdapterResult =
  | { kind: 'ok'; output: string; steps?: Step[] }
  | { kind: 'failed'; message: string; exitCode?: number | null };

export interface ProviderAdapter {
  id: ProviderId;
  run(task: TaskRequest, onOutput?: (chunk: string) => void, signal?: AbortSignal, onStep?: (u: StepUpdate) => void): Promise<AdapterResult>;
}

export type RouterEvent =
  | { type: 'attempt'; provider: ProviderId; task: TaskRequest }
  | { type: 'limited'; provider: ProviderId; until: number; message: string; task: TaskRequest }
  | { type: 'unavailable'; provider: ProviderId; message: string; task: TaskRequest }
  | { type: 'output'; provider: ProviderId; chunk: string; task: TaskRequest }
  /** The agent's process as it happens: thinking, tool calls and results. */
  | { type: 'step'; provider: ProviderId; update: StepUpdate; task: TaskRequest };

/** What happened with each provider a task tried, so failures can be explained precisely. */
export interface Attempt {
  provider: ProviderId;
  outcome: 'ok' | 'limited' | 'unavailable' | 'error' | 'skipped-exhausted';
  /** The tool's own message (tail), for failures. */
  message?: string;
  until?: number;
}

export type RouteResult =
  | { status: 'ok'; provider: ProviderId; output: string; steps?: Step[]; tried: ProviderId[]; attempts: Attempt[] }
  | { status: 'error'; provider: ProviderId; message: string; tried: ProviderId[]; attempts: Attempt[] }
  | { status: 'no-provider'; tried: ProviderId[]; nextAvailableAt?: number; attempts: Attempt[] };

const excerpt = (s: string) => {
  const t = s.trim();
  return t.length > 300 ? `…${t.slice(-300)}` : t;
};

/** If a limit message gives no reset time, wait this long before retrying. */
export const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;

export class Router {
  constructor(
    private adapters: Partial<Record<ProviderId, ProviderAdapter>>,
    private ledger: Ledger,
    private getPrefs: () => ProviderPrefs | Promise<ProviderPrefs>,
    private now: () => number = Date.now,
  ) {}

  /** Replace the available adapters (e.g. after re-detecting installed CLIs). */
  setAdapters(adapters: Partial<Record<ProviderId, ProviderAdapter>>) {
    this.adapters = adapters;
  }

  /** The order a task would try providers in right now (skipping disabled/missing). */
  async plan(task: Pick<TaskRequest, 'specialistId'>): Promise<ProviderId[]> {
    const prefs = await this.getPrefs();
    const base = (task.specialistId && prefs.overrides[task.specialistId]) || prefs.order;
    return normaliseOrder(base).filter((id) => !prefs.disabled.includes(id) && this.adapters[id]);
  }

  async route(task: TaskRequest, onEvent?: (e: RouterEvent) => void, signal?: AbortSignal): Promise<RouteResult> {
    const tried: ProviderId[] = [];
    const attempts: Attempt[] = [];
    const order = await this.plan(task);

    for (const id of order) {
      if (this.ledger.isExhausted(id, this.now())) {
        attempts.push({ provider: id, outcome: 'skipped-exhausted', until: this.ledger.get(id).exhaustedUntil, message: this.ledger.get(id).lastLimitMessage });
        continue;
      }
      const adapter = this.adapters[id]!;
      tried.push(id);
      onEvent?.({ type: 'attempt', provider: id, task });
      const started = this.now();
      const res = await adapter.run(
        task,
        (chunk) => onEvent?.({ type: 'output', provider: id, chunk, task }),
        signal,
        (update) => onEvent?.({ type: 'step', provider: id, update, task }),
      );
      const base = { at: this.now(), provider: id, projectId: task.projectId, agentId: task.agentId, ms: this.now() - started };

      if (res.kind === 'ok') {
        this.ledger.record({ ...base, outcome: 'ok' });
        attempts.push({ provider: id, outcome: 'ok' });
        return { status: 'ok', provider: id, output: res.output, steps: res.steps, tried, attempts };
      }
      if (isLimitMessage(res.message)) {
        const until = parseResetTime(res.message, this.now()) ?? this.now() + DEFAULT_COOLDOWN_MS;
        this.ledger.record({ ...base, outcome: 'limited' }, { exhaustedUntil: until, message: res.message });
        attempts.push({ provider: id, outcome: 'limited', until, message: excerpt(res.message) });
        onEvent?.({ type: 'limited', provider: id, until, message: res.message, task });
        continue; // fail over to the next provider
      }
      if (isUnavailableMessage(res.message)) {
        this.ledger.record({ ...base, outcome: 'unavailable' }, { message: res.message });
        attempts.push({ provider: id, outcome: 'unavailable', message: excerpt(res.message) });
        onEvent?.({ type: 'unavailable', provider: id, message: res.message, task });
        continue;
      }
      // A genuine task failure: another provider would likely fail the same way.
      this.ledger.record({ ...base, outcome: 'error' }, { message: res.message });
      attempts.push({ provider: id, outcome: 'error', message: excerpt(res.message) });
      return { status: 'error', provider: id, message: res.message, tried, attempts };
    }

    const resets = order.map((id) => this.ledger.get(id).exhaustedUntil).filter((x): x is number => !!x && x > this.now());
    return { status: 'no-provider', tried, nextAvailableAt: resets.length ? Math.min(...resets) : undefined, attempts };
  }
}

/** Plain-language explanation of why no provider could do the task, one line per tool. */
export function explainAttempts(attempts: Attempt[], names: Record<ProviderId, string>): string {
  if (!attempts.length) return 'No AI tools are enabled and installed. Open ⚡ AI tools to set one up.';
  const time = (t?: number) => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'later');
  const quote = (m?: string) => (m ? ` It said: "${m}"` : '');
  return attempts
    .map((a) => {
      const n = names[a.provider];
      switch (a.outcome) {
        case 'limited':
          return `${n}: reported a usage limit (until ${time(a.until)}).${quote(a.message)}`;
        case 'skipped-exhausted':
          return `${n}: skipped, marked out of usage until ${time(a.until)}. If that's wrong, press Reset in ⚡ AI tools.`;
        case 'unavailable':
          return `${n}: couldn't be used (it may not be signed in).${quote(a.message)}`;
        case 'error':
          return `${n}: failed.${quote(a.message)}`;
        default:
          return `${n}: worked.`;
      }
    })
    .join('\n');
}
