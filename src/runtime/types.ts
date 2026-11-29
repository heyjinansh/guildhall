/**
 * The contract between the visual IDE and whatever actually runs agents.
 *
 * The UI only ever consumes RuntimeEvents. Ship a new adapter (Claude Agent
 * SDK, a remote orchestrator, a replay of logs…) by implementing AgentRuntime.
 */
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
    };

export type Listener = (e: RuntimeEvent) => void;

export interface AgentRuntime {
  readonly name: string;
  start(workforce: Workforce): void;
  stop(): void;
  subscribe(fn: Listener): () => void;
  /** Send a human instruction to an agent. Optional for read-only runtimes. */
  instruct?(projectId: string, agentId: string, text: string): void;
}
