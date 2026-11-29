import { cloneCounts, Workforce } from '../core/workforce';
import { useLive } from '../state/store';

/** Left rail: the roster of specialist templates and how widely each is deployed. */
export function GuildPanel({ workforce }: { workforce: Workforce }) {
  const learnings = useLive((s) => s.learnings);
  const counts = cloneCounts(workforce);
  return (
    <aside className="guild">
      <h2>Specialists</h2>
      <ul>
        {[...workforce.specialists.values()].map((s) => {
          const learned =
            s.improvement.learnings.length +
            Object.entries(learnings)
              .filter(([k]) => k === s.id || k.startsWith(`${s.id}@`))
              .reduce((n, [, v]) => n + v.length, 0);
          return (
            <li key={s.id}>
              <span className="agent-avatar small" style={{ background: s.color }}>{s.emoji}</span>
              <div>
                <div className="name">{s.name}</div>
                <div className="muted">
                  {counts.get(s.id) ?? 0} project{counts.get(s.id) === 1 ? '' : 's'} · 📚 {learned}
                  {s.subteam.length > 0 && ` · leads ${s.subteam.length}`}
                </div>
                {s.variants.length > 0 && (
                  <div className="tags">
                    {s.variants.map((v) => <span key={v.id} className="tag">{v.emoji ?? ''} {v.id}</span>)}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
