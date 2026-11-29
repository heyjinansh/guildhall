/**
 * Deterministic positions for the project "map": the generalist sits in the
 * middle, top-level specialists ring around it, and sub-teams fan outward
 * from their lead.
 */
import { AgentInstance, GENERALIST_ID } from './workforce';

export interface Point {
  x: number;
  y: number;
}

const RING = 280;
const SUB_RADIUS = 150;
const SUB_SPREAD = Math.PI / 2.2;

export function layoutProject(agents: AgentInstance[]): Map<string, Point> {
  const pos = new Map<string, Point>();
  const children = new Map<string | null, AgentInstance[]>();
  for (const a of agents) {
    const list = children.get(a.parentId) ?? [];
    list.push(a);
    children.set(a.parentId, list);
  }

  pos.set(GENERALIST_ID, { x: 0, y: 0 });
  const top = children.get(GENERALIST_ID) ?? [];
  top.forEach((a, i) => {
    const angle = -Math.PI / 2 + (i / Math.max(top.length, 1)) * Math.PI * 2;
    place(a, { x: Math.cos(angle) * RING, y: Math.sin(angle) * RING }, angle);
  });

  function place(a: AgentInstance, p: Point, outward: number) {
    pos.set(a.id, p);
    const subs = children.get(a.id) ?? [];
    subs.forEach((s, i) => {
      const t = subs.length === 1 ? 0 : i / (subs.length - 1) - 0.5;
      const angle = outward + t * SUB_SPREAD * Math.min(subs.length, 4) / 2;
      const r = SUB_RADIUS * (1 - (a.depth - 1) * 0.2);
      place(s, { x: p.x + Math.cos(angle) * r, y: p.y + Math.sin(angle) * r }, angle);
    });
  }

  return pos;
}
