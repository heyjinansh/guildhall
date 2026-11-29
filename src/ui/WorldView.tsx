import type { Workforce } from '../core/workforce';
import { agentKey, useLive } from '../state/store';
import { usePanZoom } from './usePanZoom';

interface Props {
  workforce: Workforce;
  onOpenProject: (id: string) => void;
}

const W = 300;
const H = 220;
const GAP = 60;

/** Top-level map: every project is an island; specialists live on it as clones. */
export function WorldView({ workforce, onOpenProject }: Props) {
  const live = useLive((s) => s.agents);
  const { handlers, transform } = usePanZoom({ x: 40, y: 40, k: 1 });
  // Fit as many columns as the stage (viewport minus side panels) allows.
  const COLS = Math.max(1, Math.floor((window.innerWidth - 580 - 40) / (W + GAP)));

  return (
    <svg className="map" {...handlers}>
      <defs>
        <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0H0V40" className="grid-line" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#grid)" pointerEvents="none" />
      <g transform={transform}>
        {workforce.projects.map((p, i) => {
          const x = (i % COLS) * (W + GAP);
          const y = Math.floor(i / COLS) * (H + GAP);
          const top = p.agents.filter((a) => a.depth <= 1);
          const busy = p.agents.filter((a) => {
            const s = live[agentKey(p.def.id, a.id)]?.status;
            return s && s !== 'idle';
          }).length;
          return (
            <g
              key={p.def.id}
              transform={`translate(${x} ${y})`}
              className={`island status-${p.def.status}`}
              onClick={() => onOpenProject(p.def.id)}
              data-interactive
              role="button"
              aria-label={`Open ${p.def.name}`}
            >
              <rect width={W} height={H} rx={22} className="island-bg" style={{ stroke: p.def.color }} />
              <text x={20} y={36} className="island-title">
                {p.def.name}
              </text>
              <text x={20} y={58} className="island-meta">
                {p.def.status} · {p.agents.length} agents · {busy} busy
              </text>
              <foreignObject x={20} y={68} width={W - 40} height={56}>
                <div className="island-summary">{p.def.summary}</div>
              </foreignObject>
              {top.map((a, j) => {
                const s = live[agentKey(p.def.id, a.id)]?.status ?? 'idle';
                return (
                  <g key={a.id} transform={`translate(${36 + j * 44} ${H - 42})`} className={`mini status-${s}`}>
                    <circle r={18} fill={a.color} />
                    <text dy={6} fontSize={17} textAnchor="middle">
                      {a.emoji}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        {workforce.projects.length === 0 && (
          <text x={0} y={40} className="empty">
            No projects yet — use “＋ Create” to add one.
          </text>
        )}
      </g>
    </svg>
  );
}
