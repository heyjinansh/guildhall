import type { AgentInstance } from '../core/workforce';
import type { AgentLive } from '../state/store';
import { PROVIDERS } from '../core/providers';

interface Props {
  agent: AgentInstance;
  x: number;
  y: number;
  live?: AgentLive;
  selected: boolean;
  onSelect: () => void;
}

/** A single agent "unit" on the map. */
export function AgentToken({ agent, x, y, live, selected, onSelect }: Props) {
  const status = live?.status ?? 'idle';
  const r = agent.kind === 'generalist' ? 46 : agent.depth > 1 ? 26 : 36;
  const showBubble = live?.activity && status !== 'idle';
  return (
    <g
      transform={`translate(${x} ${y})`}
      className={`token status-${status} ${selected ? 'selected' : ''}`}
      onClick={onSelect}
      data-interactive
      role="button"
      aria-label={`${agent.name}, ${status}`}
    >
      <ellipse className="shadow" cx={0} cy={r + 6} rx={r * 0.8} ry={r * 0.22} />
      <g className="bob">
        <circle className="ring" r={r + 6} />
        <circle className="body" r={r} fill={agent.color} />
        <text className="emoji" fontSize={r * 0.95} dy={r * 0.34}>
          {agent.emoji}
        </text>
      </g>
      <text className="label" y={r + 26}>
        {agent.name}
      </text>
      {agent.depth <= 1 && (
        <text className="sublabel" y={r + 42}>
          {agent.role}
        </text>
      )}
      {live?.provider && status !== 'idle' && (
        <g className="provider-badge" transform={`translate(${r * 0.75} ${-r * 0.75})`}>
          <rect x={-4} y={-11} width={PROVIDERS[live.provider].name.length * 6.4 + 10} height={18} rx={9} />
          <text x={2} y={2}>{PROVIDERS[live.provider].name}</text>
        </g>
      )}
      {showBubble && (
        <g className="bubble" transform={`translate(0 ${-r - 22})`}>
          <rect x={-90} y={-16} width={180} height={24} rx={12} />
          <text dy={1}>{truncate(live!.activity!, 26)}</text>
        </g>
      )}
    </g>
  );
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
