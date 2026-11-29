import { useEffect, useMemo, useState } from 'react';
import { loadWorkforce } from '../core/loadWorkforce';
import { SimulatedRuntime } from '../runtime/simulated';
import type { AgentRuntime } from '../runtime/types';
import { dispatch } from '../state/store';
import { CreatePanel } from './CreatePanel';
import { GuildPanel } from './GuildPanel';
import { Inspector } from './Inspector';
import { ProjectView } from './ProjectView';
import { WorldView } from './WorldView';

export function App() {
  const workforce = useMemo(loadWorkforce, []);
  const runtime: AgentRuntime = useMemo(() => new SimulatedRuntime(), []);
  const [running, setRunning] = useState(true);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => runtime.subscribe(dispatch), [runtime]);
  useEffect(() => {
    if (running) runtime.start(workforce);
    else runtime.stop();
    return () => runtime.stop();
  }, [running, runtime, workforce]);

  const project = workforce.projects.find((p) => p.def.id === projectId) ?? null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">🏛️ Guildhall</div>
        <nav className="crumbs">
          <button className={project ? 'link' : 'current'} onClick={() => { setProjectId(null); setAgentId(null); }}>
            World
          </button>
          {project && (
            <>
              <span>›</span>
              <span className="current">{project.def.name}</span>
            </>
          )}
        </nav>
        <div className="spacer" />
        <button onClick={() => setCreating(true)}>＋ Create</button>
        <span className="muted">Runtime: {runtime.name}</span>
        <button onClick={() => setRunning((r) => !r)}>{running ? '⏸ Pause' : '▶ Run'}</button>
      </header>

      {workforce.errors.length > 0 && (
        <div className="errors">
          <strong>Workforce config problems:</strong>
          <pre>{workforce.errors.join('\n')}</pre>
        </div>
      )}

      <main className="layout">
        <GuildPanel workforce={workforce} />
        <div className="stage">
          {project ? (
            <ProjectView key={project.def.id} project={project} selectedAgent={agentId} onSelectAgent={setAgentId} />
          ) : (
            <WorldView workforce={workforce} onOpenProject={(id) => { setProjectId(id); setAgentId('generalist'); }} />
          )}
        </div>
        <Inspector workforce={workforce} project={project} agentId={agentId} runtime={runtime} />
      </main>
      {creating && <CreatePanel workforce={workforce} onClose={() => setCreating(false)} />}
    </div>
  );
}
