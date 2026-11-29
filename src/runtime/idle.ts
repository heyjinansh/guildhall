/** Placeholder runtime for the user's own workforce until a real one is connected. */
import type { AgentRuntime, Listener } from './types';

export class IdleRuntime implements AgentRuntime {
  readonly name = 'Not connected';
  start() {}
  stop() {}
  subscribe(_fn: Listener) {
    return () => {};
  }
}
