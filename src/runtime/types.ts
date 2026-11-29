/**
 * The contract between the visual IDE and whatever actually runs agents.
 *
 * The UI only ever consumes RuntimeEvents. Ship a new adapter (Claude Agent
 * SDK, a remote orchestrator, a replay of logs…) by implementing AgentRuntime.
 */
import type { ProviderId } from '../core/providers';
import type { ChannelKind } from '../core/schema';
import type { Workforce } from '../core/workforce';

export type AgentStatus = 'idle' | 'thinking' | 'working' | 'talking' | 'blocked';

export type RuntimeEvent =
  | { type: 'status'; at: number; projectId: string; agentId: string; status: AgentStatus; activity?: string }
  | {
      type: 'message';
      at: number;
      id: string;
      projectId: string;
      channelId: string;
      from: string;
      to: string;
      kind: ChannelKind;
      text: string;
    }
  /** A specialist template learned something — this is the self-improvement loop. */
  | {
      type: 'learning';
      at: number;
      templateId: string;
      /** Set when the learning is about voice/context and belongs to one variant only. */
      variantId: string | null;
      projectId: string;
      agentId: string;
      text: string;
    }
  | RunEvent;

/** Events produced by real (non-simulated) runs. */
export type RunEvent =
  /** The user gave an agent a task. */
  | { type: 'task'; at: number; projectId: string; agentId: string; prompt: string }
  /** Which AI tool an agent is using, and why it changed. */
  | {
      type: 'provider';
      at: number;
      projectId: string;
      agentId: string;
      provider: ProviderId;
      change: 'using' | 'limited' | 'unavailable';
      until?: number;
      message?: string;
    }
  /** Streaming output from the agent. */
  | { type: 'output'; at: number; projectId: string; agentId: string; chunk: string }
  /** The task finished. */
  | { type: 'result'; at: number; projectId: string; agentId: string; ok: boolean; text: string; provider?: ProviderId }
  /** An agent asked for something that needs the user's approval, or a request was decided. */
  | {
      type: 'approval';
      at: number;
      id: string;
      status: 'pending' | 'approved' | 'denied';
      projectId: string;
      agentId: string;
      summary: string;
    }
  /** Files in workforce/ changed (by an agent or by hand); the UI should reload them. */
  | { type: 'workforce-changed'; at: number }
  /** A message was added to a conversation (your chats, group chats, agent hand-offs). */
  | { type: 'thread-message'; at: number; message: ChatMessage }
  /** The Chief of Staff started or finished thinking. */
  | { type: 'chief'; at: number; status: 'thinking' | 'idle' }
  /** The Chief of Staff asked the app to show something (a panel, an employee, a project). */
  | { type: 'ui'; at: number; open: 'connections' | 'approvals' | 'ai-tools' | 'project' | 'agent'; projectId?: string; agentId?: string; connectionId?: string };

/** One message in a conversation. Threads: "hall" (you + Chief of Staff), "group:<project>", "dm:<project>/<agent>". */
export interface ChatMessage {
  id: string;
  thread: string;
  projectId: string | null;
  at: number;
  /** "user", "chief-of-staff", "system", or an agent as "project/agent". */
  from: string;
  to: string[];
  kind: 'message' | 'task' | 'result' | 'error' | 'approval' | 'system';
  text: string;
  approvalId?: string;
}

export type Listener = (e: RuntimeEvent) => void;

export interface AgentRuntime {
  readonly name: string;
  start(workforce: Workforce): void;
  stop(): void;
  subscribe(fn: Listener): () => void;
  /** Send a human instruction to an agent. Optional for read-only runtimes. */
  instruct?(projectId: string, agentId: string, text: string): void;
}
