import type { ResolvedProject, Workforce } from '../core/workforce';
import { agentKey, useLive } from '../state/store';
import { usePanZoom } from './usePanZoom';

interface Props {
  workforce: Workforce;
  onOpenProject: (id: string) => void;
}

const W = 300;
const H = 200;
const SUB_H = 76;
const GAP = 48;
const INDENT = 26;

interface Placed {
  p: ResolvedProject;
  x: number;
  y: number;
  w: number;
  h: number;
  parent?: Placed;
}

/** Top-level map: each top-level project is an island; its sub-projects hang beneath it. */
export function WorldView({ workforce, onOpenProject }: Props) {
  const live = useLive((s) => s.agents);
  const { handlers, transform } = usePanZoom({ x: 40, y: 40, k: 1 });
  const cols = Math.max(1, Math.floor((window.innerWidth - 580 - 40) / (W + GAP)));

  // Masonry layout: roots fill columns; each root's sub-tree stacks underneath it.
  const byId = new Map(workforce.projects.map((p) => [p.def.id, p]));
  // Your staff (standalone agents like an EA) come first, then projects.
  const roots = workforce.projects
    .filter((p) => !p.tree.parentId)
    .sort((a, b) => (a.def.kind === b.def.kind ? 0 : a.def.kind === 'agent' ? -1 : 1));
  const colY = Array(cols).fill(0);
  const placed: Placed[] = [];
  roots.forEach((root, i) => {
    const c = i % cols;
    const x = c * (W + GAP);
    let y = colY[c];
    const node: Placed = { p: root, x, y, w: W, h: H };
    placed.push(node);
    y += H + 14;
    const walk = (parent: Placed) => {
      for (const id of parent.p.tree.childIds) {
        const child = byId.get(id);
        if (!child) continue;
        const d = child.tree.depth;
        const n: Placed = { p: child, x: x + d * INDENT, y, w: W - d * INDENT, h: SUB_H, parent };
        placed.push(n);
        y += SUB_H + 10;
        walk(n);
      }
    };
    walk(node);
    colY[c] = y + GAP;
  });

  const busyCount = (p: ResolvedProject) =>
    p.agents.filter((a) => {
      const s = live[agentKey(p.def.id, a.id)]?.status;
      return s && s !== 'idle';
    }).length;

  return (
    <svg className="map" {...handlers}>
      <defs>
        <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0H0V40" className="grid-line" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#grid)" pointerEvents="none" />
      <g transform={transform}>
        {placed
          .filter((n) => n.parent)
          .map((n) => (
            <path
              key={`link-${n.p.def.id}`}
              className="subproject-link"
              d={`M${n.parent!.x + 14} ${n.parent!.y + n.parent!.h} V${n.y + n.h / 2} H${n.x}`}
              style={{ stroke: n.p.def.color }}
            />
          ))}
        {placed.map(({ p, x, y, w, h, parent }) => {
          const persona = p.tree.persona;
          const busy = busyCount(p);
          if (p.def.kind === 'agent' && !parent) {
            const me = p.agents[0];
            const s = live[agentKey(p.def.id, me.id)]?.status ?? 'idle';
            return (
              <g
                key={p.def.id}
                transform={`translate(${x} ${y})`}
                className={`island staff status-${p.def.status}`}
                onClick={() => onOpenProject(p.def.id)}
                data-interactive
                role="button"
                aria-label={`Open ${p.def.generalist.name}`}
              >
                <rect width={w} height={h} rx={22} className="island-bg" style={{ stroke: p.def.color }} />
                <g transform="translate(52 56)" className={`mini status-${s}`}>
                  <circle r={32} fill={p.def.color} />
                  <text dy={11} fontSize={30} textAnchor="middle">{me.emoji}</text>
                </g>
                <text x={100} y={48} className="island-title">{p.def.generalist.name}</text>
                <text x={100} y={70} className="island-meta">{me.role}{busy ? ` · busy` : ''}</text>
                {persona && (
                  <text x={w - 18} y={28} className="island-persona" textAnchor="end" style={{ fill: persona.color }}>
                    {persona.emoji} {persona.name}
                  </text>
                )}
                <foreignObject x={18} y={100} width={w - 36} height={50}>
                  <div className="island-summary">{p.def.summary}</div>
                </foreignObject>
                <text x={18} y={h - 22} className="island-meta">
                  {p.agents.length > 1 ? `Team of ${p.agents.length - 1}` : 'Works alone'}
                  {p.tree.childIds.length ? ` · ${p.tree.childIds.length} project${p.tree.childIds.length > 1 ? 's' : ''}` : ''}
                </text>
              </g>
            );
          }
          return (
            <g
              key={p.def.id}
              transform={`translate(${x} ${y})`}
              className={`island status-${p.def.status} ${parent ? 'sub' : ''}`}
              onClick={() => onOpenProject(p.def.id)}
              data-interactive
              role="button"
              aria-label={`Open ${p.def.name}`}
            >
              <rect width={w} height={h} rx={parent ? 14 : 22} className="island-bg" style={{ stroke: p.def.color }} />
              <text x={18} y={parent ? 30 : 36} className={parent ? 'island-title small' : 'island-title'}>
                {p.def.name}
              </text>
              {persona && !parent && (
                <g transform={`translate(${w - 18} 30)`}>
                  <text className="island-persona" textAnchor="end" style={{ fill: persona.color }}>
                    {persona.emoji} {persona.name}
                  </text>
                </g>
              )}
              <text x={18} y={parent ? 52 : 58} className="island-meta">
                {parent ? `${p.def.generalist.name} · ${p.agents.length} agents${busy ? ` · ${busy} busy` : ''}` : `${p.def.status} · ${p.agents.length} agents · ${busy} busy`}
              </text>
              {!parent && (
                <>
                  <foreignObject x={18} y={68} width={w - 36} height={50}>
                    <div className="island-summary">{p.def.summary}</div>
                  </foreignObject>
                  {p.agents
                    .filter((a) => a.depth <= 1)
                    .slice(0, 6)
                    .map((a, j) => {
                      const s = live[agentKey(p.def.id, a.id)]?.status ?? 'idle';
                      return (
                        <g key={a.id} transform={`translate(${34 + j * 42} ${h - 40})`} className={`mini status-${s}`}>
                          <circle r={17} fill={a.color} />
                          <text dy={6} fontSize={16} textAnchor="middle">
                            {a.emoji}
                          </text>
                        </g>
                      );
                    })}
                  {p.tree.childIds.length > 0 && (
                    <text x={w - 18} y={h - 34} textAnchor="end" className="island-meta">
                      {p.tree.childIds.length} sub-project{p.tree.childIds.length > 1 ? 's' : ''} ↓
                    </text>
                  )}
                </>
              )}
            </g>
          );
        })}
        {workforce.projects.length === 0 && (
          <text x={0} y={40} className="empty">
            Nothing here yet. Tell the Chief of Staff what you need.
          </text>
        )}
      </g>
    </svg>
  );
}
