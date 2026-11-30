import { useMemo } from 'react';
import { layoutProject, Point } from '../core/layout';
import type { ResolvedProject } from '../core/workforce';
import { agentKey, FLIGHT_DURATION_MS, useLive } from '../state/store';
import { AgentToken } from './AgentToken';
import { CHANNEL_COLORS } from './colors';
import { usePanZoom } from './usePanZoom';

interface Props {
  project: ResolvedProject;
  selectedAgent: string | null;
  onSelectAgent: (id: string | null) => void;
}

/** Curved path between two points; `bend` separates A→B from B→A. */
function arc(a: Point, b: Point, bend = 0.12) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return `M${a.x},${a.y} Q${mx - dy * bend},${my + dx * bend} ${b.x},${b.y}`;
}

export function ProjectView({ project, selectedAgent, onSelectAgent }: Props) {
  const pos = useMemo(() => layoutProject(project.agents), [project]);
  const live = useLive((s) => s.agents);
  const inFlight = useLive((s) => s.inFlight);
  // Frame every agent (with room for its circle and label) so the whole team fits, phone or desktop.
  const bounds = useMemo(() => {
    const pts = [...pos.values()];
    if (!pts.length) return undefined;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return { minX: Math.min(...xs) - 110, maxX: Math.max(...xs) + 110, minY: Math.min(...ys) - 60, maxY: Math.max(...ys) + 70 };
  }, [pos]);
  const { handlers, transform } = usePanZoom({ x: window.innerWidth / 2 - 180, y: window.innerHeight / 2, k: 0.9 }, bounds);

  const paths = useMemo(
    () =>
      Object.fromEntries(
        project.channels.map((c) => [c.id, arc(pos.get(c.from)!, pos.get(c.to)!, c.implicit ? 0.06 : 0.12)]),
      ),
    [project, pos],
  );

  const flights = inFlight.filter((m) => m.projectId === project.def.id);

  return (
    <svg className="map" {...handlers} onClick={(e) => e.target === e.currentTarget && onSelectAgent(null)}>
      <defs>
        <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0H0V40" className="grid-line" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#grid)" pointerEvents="none" />
      <g transform={transform}>
        <circle r={300} className="territory" style={{ stroke: project.def.color }} />
        {project.channels.map((c) => {
          const dim = selectedAgent && c.from !== selectedAgent && c.to !== selectedAgent;
          return (
            <path
              key={c.id}
              id={`path-${c.id}`}
              d={paths[c.id]}
              className={`channel ${c.implicit ? 'implicit' : ''} ${dim ? 'dim' : ''}`}
              stroke={CHANNEL_COLORS[c.carries]}
            />
          );
        })}
        {flights.map((m) => (
          <g key={m.id} className="packet">
            <circle r={9} fill={CHANNEL_COLORS[m.kind]}>
              <animateMotion dur={`${FLIGHT_DURATION_MS}ms`} fill="freeze" path={paths[m.channelId]} />
            </circle>
          </g>
        ))}
        {project.agents.map((a) => {
          const p = pos.get(a.id)!;
          return (
            <AgentToken
              key={a.id}
              agent={a}
              x={p.x}
              y={p.y}
              live={live[agentKey(project.def.id, a.id)]}
              selected={selectedAgent === a.id}
              onSelect={() => onSelectAgent(a.id)}
            />
          );
        })}
      </g>
      <Legend />
    </svg>
  );
}

function Legend() {
  return (
    <g className="legend" transform="translate(16 16)">
      <rect width={128} height={Object.keys(CHANNEL_COLORS).length * 20 + 14} rx={8} />
      {Object.entries(CHANNEL_COLORS).map(([k, c], i) => (
        <g key={k} transform={`translate(14 ${20 + i * 20})`}>
          <line x1={0} x2={22} y1={-4} y2={-4} stroke={c} strokeWidth={3} />
          <text x={30}>{k}</text>
        </g>
      ))}
    </g>
  );
}
