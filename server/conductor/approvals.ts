/**
 * Approvals inbox: anything an agent wants to do that needs the user's say-so.
 * Stored in .guildhall/approvals.json (local, never committed).
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Grant } from '../../src/core/access';

export type ApprovalKind =
  /** Read another project's vault (different project tree). */
  | 'read'
  /** Create a brand-new kind of specialist (not in your workforce or the library). */
  | 'new-specialist'
  /** Use a connection to send or change something (an email, a message…). */
  | 'action'
  /** Someone new messaged one of your Telegram bots. */
  | 'pair';

export type Decision = 'once' | 'always' | 'deny';

export interface ApprovalRequest {
  id: string;
  at: string;
  kind: ApprovalKind;
  /** Requesting project and agent. */
  projectId: string;
  agentId: string;
  /** For 'read': the project whose vault is requested. */
  target?: string;
  /** One line shown in the inbox. */
  summary: string;
  /** Why the agent says it needs this. */
  reason?: string;
  /** Everything to look at before deciding (e.g. the full email). */
  details?: string;
  /** What happened when it was carried out. */
  result?: string;
  /** Data needed to carry out the request once approved. */
  payload?: unknown;
  status: 'pending' | 'approved' | 'denied';
  decision?: Decision;
  decidedAt?: string;
}

interface Stored {
  requests: ApprovalRequest[];
  grants: (Grant & { once?: boolean })[];
}

export class Approvals {
  private data: Stored = { requests: [], grants: [] };
  private listeners = new Set<(r: ApprovalRequest) => void>();

  constructor(private file?: string) {}

  static async open(root: string) {
    const a = new Approvals(path.join(root, '.guildhall', 'approvals.json'));
    try {
      a.data = JSON.parse(await fs.readFile(a.file!, 'utf8'));
    } catch {
      /* first run */
    }
    return a;
  }

  onChange(fn: (r: ApprovalRequest) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  list() {
    return structuredClone(this.data);
  }

  /** Standing ("always") grants. One-time grants are only usable through consumeRead. */
  grants(): Grant[] {
    return this.data.grants.filter((g) => !g.once);
  }

  /** File a request, unless an identical one is already pending. */
  request(r: Omit<ApprovalRequest, 'id' | 'at' | 'status'>): ApprovalRequest {
    const dup = this.data.requests.find(
      (x) => x.status === 'pending' && x.kind === r.kind && x.projectId === r.projectId && x.target === r.target && x.summary === r.summary,
    );
    if (dup) return dup;
    const req: ApprovalRequest = { ...r, id: randomUUID().slice(0, 8), at: new Date().toISOString(), status: 'pending' };
    this.data.requests.unshift(req);
    this.data.requests = this.data.requests.slice(0, 500);
    this.changed(req);
    return req;
  }

  decide(id: string, decision: Decision): ApprovalRequest {
    const req = this.data.requests.find((r) => r.id === id);
    if (!req) throw new Error(`no approval request ${id}`);
    if (req.status !== 'pending') throw new Error(`request ${id} was already ${req.status}`);
    req.status = decision === 'deny' ? 'denied' : 'approved';
    req.decision = decision;
    req.decidedAt = new Date().toISOString();
    if (req.kind === 'read' && decision !== 'deny' && req.target) {
      this.data.grants.push({ kind: 'read', from: req.projectId, target: req.target, grantedAt: req.decidedAt, once: decision === 'once' });
    }
    // "Always" for an action: this agent may use this tool on this connection without asking again.
    if (req.kind === 'action' && decision === 'always' && req.target) {
      this.data.grants.push({ kind: 'tool', from: `${req.projectId}/${req.agentId}`, target: req.target, grantedAt: req.decidedAt });
    }
    this.changed(req);
    return req;
  }

  /** Use a read grant; one-time grants are consumed. Returns true if access is granted. */
  consumeRead(from: string, target: string): boolean {
    const i = this.data.grants.findIndex((g) => g.kind === 'read' && g.from === from && g.target === target);
    if (i < 0) return false;
    if (this.data.grants[i].once) {
      this.data.grants.splice(i, 1);
      void this.save();
    }
    return true;
  }

  /** Has this agent ("project/agent") been allowed to use this tool ("connection:tool") without asking? */
  hasToolGrant(agent: string, target: string): boolean {
    return this.data.grants.some((g) => g.kind === 'tool' && g.from === agent && g.target === target);
  }

  /** Record what happened when an approved request was carried out. */
  setResult(id: string, result: string) {
    const req = this.data.requests.find((r) => r.id === id);
    if (!req) return;
    req.result = result;
    this.changed(req);
  }

  get(id: string) {
    return this.data.requests.find((r) => r.id === id);
  }

  /** Remove a standing grant (the user changed their mind). */
  revoke(from: string, target: string) {
    this.data.grants = this.data.grants.filter((g) => !(g.from === from && g.target === target));
    void this.save();
  }

  private changed(r: ApprovalRequest) {
    void this.save();
    for (const l of this.listeners) l(r);
  }

  private async save() {
    if (!this.file) return;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(this.data, null, 2));
  }
}
