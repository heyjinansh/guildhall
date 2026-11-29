/** Real runtime: talks to the local conductor (dev server) over HTTP + Server-Sent Events. */
import type { AgentRuntime, Listener, RuntimeEvent } from './types';

export class ConductorRuntime implements AgentRuntime {
  readonly name = 'Your AI tools';
  private listeners = new Set<Listener>();
  private source: EventSource | null = null;

  start() {
    if (this.source) return;
    this.source = new EventSource('/api/runtime/events');
    this.source.onmessage = (m) => {
      try {
        const e = JSON.parse(m.data) as RuntimeEvent;
        for (const l of this.listeners) l(e);
      } catch {
        /* ignore malformed events */
      }
    };
  }

  stop() {
    this.source?.close();
    this.source = null;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  instruct(projectId: string, agentId: string, text: string) {
    fetch('/api/runtime/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, agentId, prompt: text }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const { error } = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          this.local({ type: 'result', at: Date.now(), projectId, agentId, ok: false, text: error });
        }
      })
      .catch(() =>
        this.local({ type: 'result', at: Date.now(), projectId, agentId, ok: false, text: 'Could not reach the local conductor. Is `npm run dev` running?' }),
      );
  }

  private local(e: RuntimeEvent) {
    for (const l of this.listeners) l(e);
  }
}
