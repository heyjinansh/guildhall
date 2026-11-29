/** Tiny external store fed by RuntimeEvents; React reads it via useSyncExternalStore. */
import { useSyncExternalStore } from 'react';
import type { AgentStatus, RuntimeEvent } from '../runtime/types';

export interface AgentLive {
  status: AgentStatus;
  activity?: string;
  updatedAt: number;
}

export interface LiveState {
  agents: Record<string, AgentLive>; // key: `${projectId}/${agentId}`
  /** Messages currently travelling along a channel (for animation). */
  inFlight: Extract<RuntimeEvent, { type: 'message' }>[];
  log: RuntimeEvent[];
  /** Runtime-acquired learnings, keyed by `templateId` or `templateId@variantId`. */
  learnings: Record<string, { text: string; at: number; projectId: string }[]>;
}

export const agentKey = (projectId: string, agentId: string) => `${projectId}/${agentId}`;

export const learningKey = (templateId: string, variantId: string | null) =>
  variantId ? `${templateId}@${variantId}` : templateId;

const FLIGHT_MS = 1400;
const LOG_MAX = 300;

let state: LiveState = { agents: {}, inFlight: [], log: [], learnings: {} };
const subs = new Set<() => void>();
const notify = () => subs.forEach((s) => s());

export function dispatch(e: RuntimeEvent) {
  const log = [e, ...state.log].slice(0, LOG_MAX);
  switch (e.type) {
    case 'status':
      state = {
        ...state,
        log,
        agents: { ...state.agents, [agentKey(e.projectId, e.agentId)]: { status: e.status, activity: e.activity, updatedAt: e.at } },
      };
      break;
    case 'message':
      state = { ...state, log, inFlight: [...state.inFlight.filter((m) => e.at - m.at < FLIGHT_MS), e] };
      setTimeout(() => {
        state = { ...state, inFlight: state.inFlight.filter((m) => m.id !== e.id) };
        notify();
      }, FLIGHT_MS);
      break;
    case 'learning': {
      const key = learningKey(e.templateId, e.variantId);
      state = {
        ...state,
        log,
        learnings: {
          ...state.learnings,
          [key]: [{ text: e.text, at: e.at, projectId: e.projectId }, ...(state.learnings[key] ?? [])].slice(0, 50),
        },
      };
      break;
    }
  }
  notify();
}

/** Clear all live state, e.g. when switching between the demo and your workforce. */
export function resetLive() {
  state = { agents: {}, inFlight: [], log: [], learnings: {} };
  notify();
}

export const FLIGHT_DURATION_MS = FLIGHT_MS;

export function useLive<T>(select: (s: LiveState) => T): T {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => select(state),
  );
}
