import { useEffect, useMemo, useState } from 'react';
import { fetchMyWorkforce, isEmpty, loadWorkforces, Mode } from '../core/loadWorkforce';
import type { Workforce } from '../core/workforce';
import { ConductorRuntime } from '../runtime/conductor';
import { SimulatedRuntime } from '../runtime/simulated';
import type { AgentRuntime } from '../runtime/types';
import { dispatch, resetLive } from '../state/store';
import { CreatePanel } from './CreatePanel';
import { GuildPanel } from './GuildPanel';
import { ApprovalsInbox, useApprovals } from './ApprovalsInbox';
import { ConnectionsPanel } from './ConnectionsPanel';
import { SchedulesPanel } from './SchedulesPanel';
import { MacAppsPrompt } from './MacApps';
import { Inspector } from './Inspector';
import { PersonaBadge } from './PersonaBadge';
import { Onboarding } from './Onboarding';
import { ProvidersEditor } from './ProvidersEditor';
import { DEMO_TOUR, TourCard } from './Tour';
import { ProjectView } from './ProjectView';
import { WorldView } from './WorldView';
import { chatEvent, onUiRequest } from './chat/chatBus';
import { useRoute } from './chat/route';
import { Workspace } from './chat/Workspace';

const MODE_KEY = 'guildhall.mode';
const TOUR_KEY = 'guildhall.tourSeen';

function tourSeen() {
  try {
    return localStorage.getItem(TOUR_KEY) === '1';
  } catch {
    return false;
  }
}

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
  const bundled = useMemo(loadWorkforces, []);
  // Your workforce is loaded live from the conductor (falls back to the bundled copy in a static build).
  const [mine, setMine] = useState<Workforce>(bundled.mine);
  const workforces = { demo: bundled.demo, mine };
  // The address bar decides the screen, so back/forward work inside the app.
  const [route, navigate] = useRoute();
  const mode: Mode = route.view === 'demo' ? 'demo' : 'mine';
  const workforce = workforces[mode];
  const reloadMine = () => fetchMyWorkforce().then(setMine).catch(() => {});
  useEffect(() => {
    reloadMine();
  }, []);
  // The demo is always simulated; your workforce runs on your own AI tools via the local conductor.
  const runtime: AgentRuntime = useMemo(() => (mode === 'demo' ? new SimulatedRuntime() : new ConductorRuntime()), [mode]);
  const [running, setRunning] = useState(true);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showProviders, setShowProviders] = useState(false);
  const [showApprovals, setShowApprovals] = useState(false);
  const [showConnections, setShowConnections] = useState(false);
  const [showSchedules, setShowSchedules] = useState(false);
  const approvals = useApprovals();
  // Auto-start the tour the first time someone lands in the demo.
  const [tour, setTour] = useState<number | null>(() => (mode === 'demo' && !tourSeen() ? 0 : null));

  const goToStep = (i: number | null) => {
    setTour(i);
    if (i === null) {
      try {
        localStorage.setItem(TOUR_KEY, '1');
      } catch {
        /* storage unavailable */
      }
      return;
    }
    const step = DEMO_TOUR[i];
    if (step.project !== undefined) setProjectId(step.project);
    if (step.agent !== undefined) setAgentId(step.agent);
  };
  const spot = tour !== null && mode === 'demo' ? DEMO_TOUR[tour].spot : undefined;

  const setMode = (m: Mode) => {
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* storage unavailable */
    }
    resetLive();
    setTour(null);
    setProjectId(null);
    setAgentId(null);
    navigate(m === 'demo' ? { view: 'demo' } : { view: 'hall' });
  };
  // First visit with nothing set up yet: start in the demo, as before.
  useEffect(() => {
    if (!window.location.hash && initialMode(isEmpty(bundled.mine)) === 'demo' && isEmpty(bundled.mine)) navigate({ view: 'demo' });
  }, []);
  // The Chief of Staff can open panels or take you to a team.
  useEffect(
    () =>
      onUiRequest((e) => {
        if (e.open === 'connections') setShowConnections(true);
        else if (e.open === 'approvals') setShowApprovals(true);
        else if (e.open === 'ai-tools') setShowProviders(true);
        else if (e.projectId) navigate({ view: 'team', projectId: e.projectId, ...(e.open === 'agent' && e.agentId ? { agentId: e.agentId } : {}) });
      }),
    [],
  );

  useEffect(
    () =>
      runtime.subscribe((e) => {
        if (e.type === 'workforce-changed') reloadMine();
        chatEvent(e);
        dispatch(e);
      }),
    [runtime],
  );
  useEffect(() => {
    if (running) runtime.start(workforce);
    else runtime.stop();
    return () => runtime.stop();
  }, [running, runtime, workforce]);

  const project = workforce.projects.find((p) => p.def.id === projectId) ?? null;
  const needsSetup = mode === 'mine' && isEmpty(workforce);
  /** The project and its ancestors, top-level first (for the breadcrumb). */
  const ancestry = (id: string) => {
    const out: typeof workforce.projects = [];
    let cur = workforce.projects.find((p) => p.def.id === id);
    while (cur && !out.includes(cur)) {
      out.unshift(cur);
      cur = workforce.projects.find((p) => p.def.id === cur!.tree.parentId);
    }
    return out;
  };

  return (
    <div className={`app mode-${mode}`}>
      <header className={`topbar ${spot === 'topbar' ? 'tour-spot' : ''}`}>
        <div className="brand">🏛️ Guildhall</div>
        <div className="mode-switch" role="tablist" aria-label="Workspace">
          <button role="tab" aria-selected={mode === 'demo'} className={mode === 'demo' ? 'active' : ''} onClick={() => setMode('demo')}>
            Demo
          </button>
          <button role="tab" aria-selected={mode === 'mine'} className={mode === 'mine' ? 'active' : ''} onClick={() => setMode('mine')}>
            My workforce
          </button>
        </div>
        {mode === 'demo' && <nav className="crumbs">
          <button className={project ? 'link' : 'current'} onClick={() => { setProjectId(null); setAgentId(null); }}>
            World
          </button>
          {project &&
            ancestry(project.def.id).map((p, i, all) => (
              <span key={p.def.id} className="crumb">
                <span>›</span>
                {i === all.length - 1 ? (
                  <span className="current">{p.def.name}</span>
                ) : (
                  <button className="link" onClick={() => { setProjectId(p.def.id); setAgentId('generalist'); }}>{p.def.name}</button>
                )}
              </span>
            ))}
          {project && <PersonaBadge project={project} />}
        </nav>}
        <div className="spacer" />
        {mode === 'mine' && (
          <button className={approvals.pending.length ? 'attention' : ''} onClick={() => setShowApprovals(true)}>
            🔔 Approvals{approvals.pending.length ? ` (${approvals.pending.length})` : ''}
          </button>
        )}
        {mode === 'mine' && <button onClick={() => setShowSchedules(true)}>⏰ Schedules</button>}
        {mode === 'mine' && <button onClick={() => setShowConnections(true)}>🔌 Connections</button>}
        {mode === 'mine' && <button onClick={() => setShowProviders(true)}>⚡ AI tools</button>}
        {mode === 'mine' && <button onClick={() => setCreating(true)}>＋ Create</button>}
        {mode === 'demo' && <span className="muted">Runtime: {runtime.name}</span>}
        {mode === 'demo' && <button onClick={() => setRunning((r) => !r)}>{running ? '⏸ Pause' : '▶ Run'}</button>}
      </header>

      {mode === 'demo' && (
        <div className="demo-banner">
          <span>
            <strong>Demo</strong>: an example workforce with <em>simulated</em> agents. Nothing here calls an AI.
          </span>
          <span className="banner-actions">
            <button onClick={() => goToStep(0)}>▶ Take the tour</button>
            <button className="primary-sm" onClick={() => setMode('mine')}>Set up my own workforce →</button>
          </span>
        </div>
      )}

      {workforce.errors.length > 0 && (
        <div className="errors">
          <strong>Workforce config problems:</strong>
          <pre>{workforce.errors.join('\n')}</pre>
        </div>
      )}

      {mode === 'mine' ? (
        <Workspace
          workforce={mine}
          runtime={runtime}
          route={route}
          navigate={navigate}
          approvals={approvals.requests as never}
          reloadApprovals={approvals.reload}
        />
      ) : needsSetup ? (
        <Onboarding library={workforces.demo.specialists} onOpenDemo={() => setMode('demo')} />
      ) : (
      <main className="layout">
        <div className={`region ${spot === 'guild' ? 'tour-spot' : ''}`}>
          <GuildPanel workforce={workforce} />
        </div>
        <div className={`stage ${spot === 'stage' ? 'tour-spot' : ''}`}>
          {project ? (
            <ProjectView key={`${mode}-${project.def.id}`} project={project} selectedAgent={agentId} onSelectAgent={setAgentId} />
          ) : (
            <WorldView workforce={workforce} onOpenProject={(id) => { setProjectId(id); setAgentId('generalist'); }} />
          )}
        </div>
        <div className={`region ${spot === 'inspector' ? 'tour-spot' : ''}`}>
          <Inspector
            workforce={workforce}
            project={project}
            agentId={agentId}
            runtime={runtime}
            onOpenProject={(id) => { setProjectId(id); setAgentId('generalist'); }}
          />
        </div>
      </main>
      )}
      {tour !== null && mode === 'demo' && (
        <TourCard
          steps={DEMO_TOUR}
          index={tour}
          onNext={() => goToStep(Math.min(tour + 1, DEMO_TOUR.length - 1))}
          onBack={() => goToStep(Math.max(tour - 1, 0))}
          onClose={() => goToStep(null)}
          onFinish={() => {
            goToStep(null);
            setMode('mine');
          }}
        />
      )}
      {mode === 'mine' && <MacAppsPrompt />}
      {showSchedules && <SchedulesPanel workforce={mine} onClose={() => setShowSchedules(false)} />}
      {showConnections && <ConnectionsPanel workforce={mine} onClose={() => setShowConnections(false)} />}
      {showApprovals && <ApprovalsInbox requests={approvals.requests} reload={approvals.reload} onClose={() => setShowApprovals(false)} />}
      {showProviders && (
        <div className="modal-backdrop" onClick={() => setShowProviders(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="AI tools">
            <header>
              <strong>AI tools</strong>
              <button className="ghost" onClick={() => setShowProviders(false)} aria-label="Close">✕</button>
            </header>
            <div className="modal-body">
              <ProvidersEditor />
            </div>
          </div>
        </div>
      )}
      {creating && <CreatePanel workforce={workforce} library={workforces.demo.specialists} onClose={() => setCreating(false)} />}
    </div>
  );
}
