/**
 * Live conversations in the browser: a cache of messages per thread, kept up
 * to date by the conductor's events, plus the Chief of Staff's status.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ChatMessage, RuntimeEvent, Step } from '../../runtime/types';

const threads = new Map<string, ChatMessage[]>();
let chiefThinking = false;
/** What each agent is doing right now, step by step, keyed "project/agent" (Chief of Staff: "_hall/chief-of-staff"). */
const liveSteps = new Map<string, Step[]>();
export const CHIEF_KEY = '_hall/chief-of-staff';

function applyStep(key: string, u: Extract<RuntimeEvent, { type: 'step' }>['update']) {
  const list = [...(liveSteps.get(key) ?? [])];
  const i = list.findIndex((x) => x.id === u.step.id);
  if (i < 0) list.push({ kind: 'text', text: '', ...u.step } as Step);
  else list[i] = u.append ? { ...list[i], text: list[i].text + (u.step.text ?? '') } : { ...list[i], ...u.step };
  liveSteps.set(key, list);
}
let version = 0;
const subs = new Set<() => void>();
const uiSubs = new Set<(e: Extract<RuntimeEvent, { type: 'ui' }>) => void>();
const notify = () => {
  version++;
  subs.forEach((s) => s());
};

/** Feed runtime events in (called from App). */
export function chatEvent(e: RuntimeEvent) {
  if (e.type === 'thread-message') {
    const list = threads.get(e.message.thread);
    if (list && !list.some((m) => m.id === e.message.id)) threads.set(e.message.thread, [...list, e.message]);
    // The reply carries its own steps now; stop showing the live ones.
    if (e.message.kind === 'result' || e.message.kind === 'error') liveSteps.delete(e.message.from === 'chief-of-staff' ? CHIEF_KEY : e.message.from);
    notify();
  } else if (e.type === 'step') {
    applyStep(`${e.projectId}/${e.agentId}`, e.update);
    notify();
  } else if (e.type === 'task') {
    liveSteps.delete(`${e.projectId}/${e.agentId}`);
    notify();
  } else if (e.type === 'chief') {
    chiefThinking = e.status === 'thinking';
    if (chiefThinking) liveSteps.delete(CHIEF_KEY);
    notify();
  } else if (e.type === 'ui') {
    uiSubs.forEach((f) => f(e));
  }
}

export function onUiRequest(f: (e: Extract<RuntimeEvent, { type: 'ui' }>) => void) {
  uiSubs.add(f);
  return () => void uiSubs.delete(f);
}

const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const useVersion = () => useSyncExternalStore(subscribe, () => version);

/** Live steps for an agent while it works. */
export function useLiveSteps(key: string): Step[] {
  useVersion();
  return liveSteps.get(key) ?? [];
}

export function useChiefThinking() {
  useVersion();
  return chiefThinking;
}

/** Messages in one thread, loaded once and then kept live. */
export function useThread(thread: string) {
  useVersion();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/threads/${encodeURIComponent(thread)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((list: ChatMessage[]) => {
        if (cancelled) return;
        const live = threads.get(thread) ?? [];
        const ids = new Set(list.map((m) => m.id));
        threads.set(thread, [...list, ...live.filter((m) => !ids.has(m.id))].sort((a, b) => a.at - b.at));
        setError(null);
        notify();
      })
      .catch((e) => !cancelled && setError(e.message === 'Failed to fetch' ? 'Can’t reach Guildhall. Is npm run dev running?' : e.message));
    if (!threads.has(thread)) threads.set(thread, []);
    return () => {
      cancelled = true;
    };
  }, [thread]);
  return { messages: threads.get(thread) ?? [], error };
}

/** Summary of every thread (latest message), refreshed when anything new arrives. */
export function useThreadList() {
  const v = useVersion();
  const [list, setList] = useState<{ thread: string; count: number; last: ChatMessage }[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      fetch('/api/threads/')
        .then((r) => (r.ok ? r.json() : []))
        .then(setList)
        .catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [v]);
  return list;
}

export async function postMessage(thread: string, text: string) {
  const res = await fetch(`/api/threads/${encodeURIComponent(thread)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  return res.json();
}
