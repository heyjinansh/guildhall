/**
 * Who may see what. Each project is a vault:
 * - a project can read its own vault;
 * - a sub-project can read its ancestors' vaults (it needs their context);
 * - a project can read its descendants' vaults (to see their results);
 * - everything else (siblings, cousins, other top-level projects, other personas)
 *   needs the user's explicit approval.
 */
import type { Workforce } from './workforce';

export type Relation = 'same' | 'ancestor' | 'descendant' | 'unrelated';

/** How `target` relates to `from`: e.g. 'ancestor' means target is an ancestor of from. */
export function relation(wf: Workforce, from: string, target: string): Relation {
  if (from === target) return 'same';
  const byId = new Map(wf.projects.map((p) => [p.def.id, p]));
  const ancestors = (id: string) => {
    const out: string[] = [];
    let cur = byId.get(id)?.tree.parentId ?? null;
    while (cur && !out.includes(cur)) {
      out.push(cur);
      cur = byId.get(cur)?.tree.parentId ?? null;
    }
    return out;
  };
  if (ancestors(from).includes(target)) return 'ancestor';
  if (ancestors(target).includes(from)) return 'descendant';
  return 'unrelated';
}

export type AccessDecision = { allowed: true; reason: string } | { allowed: false; needsApproval: true; reason: string };

export function canRead(wf: Workforce, from: string, target: string, grants: Grant[] = []): AccessDecision {
  const rel = relation(wf, from, target);
  if (rel === 'same') return { allowed: true, reason: 'own vault' };
  if (rel === 'ancestor') return { allowed: true, reason: 'parent project context' };
  if (rel === 'descendant') return { allowed: true, reason: 'sub-project results' };
  if (grants.some((g) => g.kind === 'read' && g.from === from && g.target === target)) {
    return { allowed: true, reason: 'you allowed this permanently' };
  }
  return { allowed: false, needsApproval: true, reason: 'different project tree; needs your approval' };
}

/** A standing permission the user granted ("always allow"). */
export interface Grant {
  kind: 'read' | 'capability' | 'tool';
  /** Project asking (for tool grants: "project/agent"). */
  from: string;
  /** Project whose vault (read) or capability owner (capability) is being used. */
  target: string;
  /** For capability grants, e.g. "payments". */
  capability?: string;
  grantedAt: string;
}
