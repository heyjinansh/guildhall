import type { ResolvedProject } from '../core/workforce';

/** Shows which side of your life (vault family) a project belongs to, e.g. 💼 Work or 🏠 Personal. */
export function PersonaBadge({ project, compact = false }: { project: ResolvedProject; compact?: boolean }) {
  const p = project.tree.persona;
  if (!p) return null;
  return (
    <span className="persona" style={{ borderColor: p.color, color: p.color }} title={`${p.name} vault`}>
      {p.emoji}
      {!compact && ` ${p.name}`}
    </span>
  );
}
