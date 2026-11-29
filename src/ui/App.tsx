import { useEffect, useMemo, useState } from 'react';
import { isEmpty, loadWorkforces, Mode } from '../core/loadWorkforce';
import { IdleRuntime } from '../runtime/idle';
import { SimulatedRuntime } from '../runtime/simulated';
import type { AgentRuntime } from '../runtime/types';
import { dispatch, resetLive } from '../state/store';
import { CreatePanel } from './CreatePanel';
import { GuildPanel } from './GuildPanel';
import { Inspector } from './Inspector';
import { ProjectView } from './ProjectView';
import { WorldView } from './WorldView';

const MODE_KEY = 'guildhall.mode';

function initialMode(mineEmpty: boolean): Mode {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === 'demo' || saved === 'mine') return saved;
  } catch {
    /* storage unavailable */
  }
  return mineEmpty ? 'demo' : 'mine';
}

export function App() {
  const workforces = useMemo(loadWorkforces, []);
  const [mode, setModeState] = useState<Mode>(() => initialMode(isEmpty(workforces.mine)));
  const workforce = workforces[mode];
  // The demo is always simulated; your workforce uses a real runtime (not connected yet).
  const runtime: AgentRuntime = useMemo(() => (mode === 'demo' ? new SimulatedRuntime() : new IdleRuntime()), [mode]);
  const [running, setRunning] = useState(true);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const setMode = (m: Mode) => {
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* storage unavailable */
    }
    resetLive();
    setProjectId(null);
    setAgentId(null);
    setModeState(m);
  };

  useEffect(() => runtime.subscribe(dispatch), [runtime]);
  useEffect(() => {
    if (running) runtime.start(workforce);
    else runtime.stop();
    return () => runtime.stop();
  }, [running, runtime, workforce]);

  const project = workforce.projects.find((p) => p.def.id === projectId) ?? null;

  return (
    <div className={`app mode-${mode}`}>
      <header className="topbar">
        <div className="brand">🏛️ Guildhall</div>
        <div className="mode-switch" role="tablist" aria-label="Workspace">
          <button role="tab" aria-selected={mode === 'demo'} className={mode === 'demo' ? 'active' : ''} onClick={() => setMode('demo')}>
            Demo
          </button>
          <button role="tab" aria-selected={mode === 'mine'} className={mode === 'mine' ? 'active' : ''} onClick={() => setMode('mine')}>
            My workforce
          </button>
        </div>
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
        {mode === 'mine' && <button onClick={() => setCreating(true)}>＋ Create</button>}
        <span className="muted">Runtime: {runtime.name}</span>
        <button onClick={() => setRunning((r) => !r)}>{running ? '⏸ Pause' : '▶ Run'}</button>
      </header>

      {mode === 'demo' && (
        <div className="demo-banner">
          <span>
            <strong>Demo</strong>: an example workforce with <em>simulated</em> agents. Nothing here calls an AI.
          </span>
          <button className="primary-sm" onClick={() => setMode('mine')}>Set up my own workforce →</button>
        </div>
      )}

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
            <ProjectView key={`${mode}-${project.def.id}`} project={project} selectedAgent={agentId} onSelectAgent={setAgentId} />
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
