import type { Connection } from '../../src/core/connections';
import type { SecretStore } from './secrets';

/** A tool a connection offers. `effect: 'write'` is anything that sends or changes something. */
export interface ConnTool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  effect: 'read' | 'write';
  /** One line for the approvals inbox, e.g. "Send email to sam@x.com: Lunch?". */
  summarize?(args: Record<string, unknown>): string;
  /** Everything the user should see before approving (the full email, the message…). */
  preview?(args: Record<string, unknown>): string;
}

export interface CallResult {
  message: string;
  data?: unknown;
}

export interface ConnStatus {
  ok: boolean;
  /** e.g. "Signed in as you@gmail.com" or what to do next. */
  message: string;
  /** The UI shows a "Sign in with Google" button when this is set. */
  needsSignIn?: boolean;
}

/** Runs one connection. Created by the hub from the connection's YAML; recreated when it changes. */
export interface Driver {
  tools(): Promise<ConnTool[]>;
  call(tool: string, args: Record<string, unknown>): Promise<CallResult>;
  status(): Promise<ConnStatus>;
  stop?(): void;
}

export interface DriverContext<C extends Connection = Connection> {
  def: C;
  secrets: SecretStore;
  /** Read one of this connection's secrets. */
  secret(key: string): Promise<string | undefined>;
  fetch: typeof fetch;
  log(msg: string): void;
}

/** Thrown for problems the agent (or user) should read as plain text. */
export class ConnError extends Error {}

export const str = (description: string) => ({ type: 'string', description });
export const argStr = (a: Record<string, unknown>, k: string, required = false): string => {
  const v = a[k];
  if (v === undefined || v === null || v === '') {
    if (required) throw new ConnError(`${k} is required`);
    return '';
  }
  return String(v);
};
