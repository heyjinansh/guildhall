/**
 * Routes a task to the user's first available provider, in their preference
 * order, and fails over when a provider runs out of usage.
 */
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
  | { kind: 'ok'; output: string }
  | { kind: 'failed'; message: string; exitCode?: number | null };

export interface ProviderAdapter {
  id: ProviderId;
  run(task: TaskRequest, onOutput?: (chunk: string) => void, signal?: AbortSignal): Promise<AdapterResult>;
}

export type RouterEvent =
  | { type: 'attempt'; provider: ProviderId; task: TaskRequest }
  | { type: 'limited'; provider: ProviderId; until: number; message: string; task: TaskRequest }
  | { type: 'unavailable'; provider: ProviderId; message: string; task: TaskRequest }
  | { type: 'output'; provider: ProviderId; chunk: string; task: TaskRequest };

export type RouteResult =
  | { status: 'ok'; provider: ProviderId; output: string; tried: ProviderId[] }
  | { status: 'error'; provider: ProviderId; message: string; tried: ProviderId[] }
  | { status: 'no-provider'; tried: ProviderId[]; nextAvailableAt?: number };

/** If a limit message gives no reset time, wait this long before retrying. */
export const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;

export class Router {
  constructor(
    private adapters: Partial<Record<ProviderId, ProviderAdapter>>,
    private ledger: Ledger,
    private getPrefs: () => ProviderPrefs | Promise<ProviderPrefs>,
    private now: () => number = Date.now,
  ) {}

  /** The order a task would try providers in right now (skipping disabled/missing). */
  async plan(task: Pick<TaskRequest, 'specialistId'>): Promise<ProviderId[]> {
    const prefs = await this.getPrefs();
    const base = (task.specialistId && prefs.overrides[task.specialistId]) || prefs.order;
    return normaliseOrder(base).filter((id) => !prefs.disabled.includes(id) && this.adapters[id]);
  }

  async route(task: TaskRequest, onEvent?: (e: RouterEvent) => void, signal?: AbortSignal): Promise<RouteResult> {
    const tried: ProviderId[] = [];
    const order = await this.plan(task);

    for (const id of order) {
      if (this.ledger.isExhausted(id, this.now())) continue;
      const adapter = this.adapters[id]!;
      tried.push(id);
      onEvent?.({ type: 'attempt', provider: id, task });
      const started = this.now();
      const res = await adapter.run(task, (chunk) => onEvent?.({ type: 'output', provider: id, chunk, task }), signal);
      const base = { at: this.now(), provider: id, projectId: task.projectId, agentId: task.agentId, ms: this.now() - started };

      if (res.kind === 'ok') {
        this.ledger.record({ ...base, outcome: 'ok' });
        return { status: 'ok', provider: id, output: res.output, tried };
      }
      if (isLimitMessage(res.message)) {
        const until = parseResetTime(res.message, this.now()) ?? this.now() + DEFAULT_COOLDOWN_MS;
        this.ledger.record({ ...base, outcome: 'limited' }, { exhaustedUntil: until, message: res.message });
        onEvent?.({ type: 'limited', provider: id, until, message: res.message, task });
        continue; // fail over to the next provider
      }
      if (isUnavailableMessage(res.message)) {
        this.ledger.record({ ...base, outcome: 'unavailable' });
        onEvent?.({ type: 'unavailable', provider: id, message: res.message, task });
        continue;
      }
      // A genuine task failure: another provider would likely fail the same way.
      this.ledger.record({ ...base, outcome: 'error' });
      return { status: 'error', provider: id, message: res.message, tried };
    }

    const resets = order.map((id) => this.ledger.get(id).exhaustedUntil).filter((x): x is number => !!x && x > this.now());
    return { status: 'no-provider', tried, nextAvailableAt: resets.length ? Math.min(...resets) : undefined };
  }
}
