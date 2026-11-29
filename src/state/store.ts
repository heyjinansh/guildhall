/** Tiny external store fed by RuntimeEvents; React reads it via useSyncExternalStore. */
import { useSyncExternalStore } from 'react';
import type { ProviderId } from '../core/providers';
import type { AgentStatus, RuntimeEvent } from '../runtime/types';

export interface AgentLive {
  status: AgentStatus;
  activity?: string;
  updatedAt: number;
  /** The AI tool this agent is currently using (real runtime only). */
  provider?: ProviderId;
}

export interface TranscriptEntry {
  at: number;
  role: 'user' | 'agent' | 'system' | 'error';
  text: string;
  provider?: ProviderId;
  /** True while output is still streaming in. */
  streaming?: boolean;
}

export interface LiveState {
  agents: Record<string, AgentLive>; // key: `${projectId}/${agentId}`
  /** Messages currently travelling along a channel (for animation). */
  inFlight: Extract<RuntimeEvent, { type: 'message' }>[];
  log: RuntimeEvent[];
  /** Runtime-acquired learnings, keyed by `templateId` or `templateId@variantId`. */
  learnings: Record<string, { text: string; at: number; projectId: string }[]>;
  /** Conversation with each agent, keyed like `agents`. */
  transcripts: Record<string, TranscriptEntry[]>;
}

export const agentKey = (projectId: string, agentId: string) => `${projectId}/${agentId}`;

export const learningKey = (templateId: string, variantId: string | null) =>
  variantId ? `${templateId}@${variantId}` : templateId;

const FLIGHT_MS = 1400;
const LOG_MAX = 300;

let state: LiveState = { agents: {}, inFlight: [], log: [], learnings: {}, transcripts: {} };
const subs = new Set<() => void>();
const notify = () => subs.forEach((s) => s());

export function dispatch(e: RuntimeEvent) {
  const log = [e, ...state.log].slice(0, LOG_MAX);
  if (e.type === 'workforce-changed') {
    notify();
    return;
  }
  switch (e.type) {
    case 'status':
      state = {
        ...state,
        log,
        agents: {
          ...state.agents,
          [agentKey(e.projectId, e.agentId)]: {
            ...state.agents[agentKey(e.projectId, e.agentId)],
            status: e.status,
            activity: e.activity,
            updatedAt: e.at,
          },
        },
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
    case 'approval':
      state = { ...state, log };
      break;
    case 'task':
      state = { ...state, log, transcripts: appendEntry(e.projectId, e.agentId, { at: e.at, role: 'user', text: e.prompt }) };
      break;
    case 'provider': {
      const key = agentKey(e.projectId, e.agentId);
      const name = PROVIDER_NAMES[e.provider];
      const text =
        e.change === 'using'
          ? `Using ${name}`
          : e.change === 'limited'
            ? `${name} is out of usage${e.until ? ` until ${new Date(e.until).toLocaleTimeString()}` : ''}; switching to the next tool`
            : `${name} couldn't be used (not signed in?); trying the next tool`;
      const detail = e.change !== 'using' && e.message ? ` — "${e.message.trim().slice(-200)}"` : '';
      state = {
        ...state,
        log,
        agents: e.change === 'using' ? { ...state.agents, [key]: { ...(state.agents[key] ?? { status: 'working', updatedAt: e.at }), provider: e.provider } } : state.agents,
        transcripts: appendEntry(e.projectId, e.agentId, { at: e.at, role: 'system', text: text + detail, provider: e.provider }),
      };
      break;
    }
    case 'output': {
      const key = agentKey(e.projectId, e.agentId);
      const list = state.transcripts[key] ?? [];
      const last = list[list.length - 1];
      const next =
        last?.role === 'agent' && last.streaming
          ? [...list.slice(0, -1), { ...last, text: last.text + e.chunk }]
          : [...list, { at: e.at, role: 'agent' as const, text: e.chunk, streaming: true, provider: state.agents[key]?.provider }];
      state = { ...state, transcripts: { ...state.transcripts, [key]: next } };
      break;
    }
    case 'result': {
      const key = agentKey(e.projectId, e.agentId);
      const list = state.transcripts[key] ?? [];
      const last = list[list.length - 1];
      let next: TranscriptEntry[];
      if (e.ok && last?.role === 'agent' && last.streaming) next = [...list.slice(0, -1), { ...last, text: e.text || last.text, streaming: false }];
      else next = [...list, { at: e.at, role: e.ok ? 'agent' : 'error', text: e.text, provider: e.provider }];
      state = { ...state, log, transcripts: { ...state.transcripts, [key]: next.slice(-100) } };
      break;
    }
  }
  notify();
}

const PROVIDER_NAMES: Record<ProviderId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  gemini: 'Gemini',
};

function appendEntry(projectId: string, agentId: string, entry: TranscriptEntry) {
  const key = agentKey(projectId, agentId);
  return { ...state.transcripts, [key]: [...(state.transcripts[key] ?? []), entry].slice(-100) };
}

/** Clear all live state, e.g. when switching between the demo and your workforce. */
export function resetLive() {
  state = { agents: {}, inFlight: [], log: [], learnings: {}, transcripts: {} };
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
