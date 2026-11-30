/**
 * The main screen for your own workforce: conversations on the left, the
 * open conversation in the middle, and who's doing what (map, tasks, profile)
 * on the right. The Chief of Staff chat is the place to ask for anything.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '../../runtime/types';
import type { AgentRuntime } from '../../runtime/types';
import type { ResolvedProject, Workforce } from '../../core/workforce';
import { agentKey, useLive } from '../../state/store';
import { Inspector } from '../Inspector';
import { Markdown } from '../Markdown';
import { ProjectView } from '../ProjectView';
import { WorldView } from '../WorldView';
import { CHIEF_KEY, postMessage, useChiefThinking, useLiveSteps, useThread, useThreadList } from './chatBus';
import { Process, ProcessSummary } from './Process';
import { Route, routeThread } from './route';
import { DataView } from './DataView';

export interface ApprovalLite {
  id: string;
  kind: string;
  status: 'pending' | 'approved' | 'denied';
  decision?: string;
  result?: string;
}

interface Props {
  workforce: Workforce;
  runtime: AgentRuntime;
  route: Route;
  navigate: (r: Route) => void;
  approvals: ApprovalLite[];
  reloadApprovals: () => void;
}

const GROUPING_KEY = 'guildhall.grouping';

export function Workspace({ workforce, runtime, route, navigate, approvals, reloadApprovals }: Props) {
  const thread = routeThread(route);
  const project = route.view === 'team' ? (workforce.projects.find((p) => p.def.id === route.projectId) ?? null) : null;
  const agentId = route.view === 'team' ? route.agentId : undefined;
  // On a phone only one pane fits: the list, the chat, or the visuals. Desktop shows all three and ignores this.
  const [pane, setPane] = useState<PhonePane>('chat');
  const openFromList = (r: Route) => {
    navigate(r);
    setPane('chat');
  };
  const pending = approvals.filter((a) => a.status === 'pending').length;
  return (
    <main className="workspace" data-pane={pane}>
      <Sidebar workforce={workforce} route={route} navigate={openFromList} pending={pending} />
      <ChatPane key={thread} thread={thread} workforce={workforce} project={project} agentId={agentId} navigate={navigate} approvals={approvals} reloadApprovals={reloadApprovals} />
      <RightPane workforce={workforce} project={project} agentId={agentId} runtime={runtime} navigate={navigate} />
      <nav className="phone-tabs" aria-label="Show">
        {PHONE_PANES.map((p) => (
          <button key={p.id} className={pane === p.id ? 'active' : ''} aria-current={pane === p.id} onClick={() => setPane(p.id)}>
            <span aria-hidden>{p.icon}</span>
            {p.label}
            {p.id === 'list' && pending > 0 && <span className="badge">{pending}</span>}
          </button>
        ))}
      </nav>
    </main>
  );
}

type PhonePane = 'list' | 'chat' | 'visuals';
const PHONE_PANES: { id: PhonePane; label: string; icon: string }[] = [
  { id: 'list', label: 'Team', icon: '👥' },
  { id: 'chat', label: 'Chat', icon: '💬' },
  { id: 'visuals', label: 'Visuals', icon: '🗺️' },
];

// ---------------------------------------------------------------- sidebar

function Sidebar({ workforce, route, navigate, pending }: { workforce: Workforce; route: Route; navigate: (r: Route) => void; pending: number }) {
  const [grouping, setGrouping] = useState<'employee' | 'project'>(() => (localStorage.getItem(GROUPING_KEY) as 'employee' | 'project') ?? 'employee');
  const setG = (g: 'employee' | 'project') => {
    setGrouping(g);
    localStorage.setItem(GROUPING_KEY, g);
  };
  const threads = useThreadList();
  const lastAt = useMemo(() => new Map(threads.map((t) => [t.thread, t.last.at])), [threads]);
  const live = useLive((s) => s.agents);
  const busy = (p: ResolvedProject) => p.agents.some((a) => ['thinking', 'working', 'talking'].includes(live[agentKey(p.def.id, a.id)]?.status ?? ''));
  const byId = new Map(workforce.projects.map((p) => [p.def.id, p]));
  const employees = workforce.projects.filter((p) => p.def.kind === 'agent');
  const projects = workforce.projects.filter((p) => p.def.kind === 'project');
  const activeProject = route.view === 'team' ? route.projectId : null;
  const activeAgent = route.view === 'team' ? route.agentId : undefined;

  const TeamItem = ({ p, depth = 0, label }: { p: ResolvedProject; depth?: number; label?: string }) => {
    const open = activeProject === p.def.id;
    const isAgent = p.def.kind === 'agent';
    return (
      <>
        <button
          className={`conv ${open && !activeAgent ? 'active' : ''}`}
          style={{ paddingLeft: 10 + depth * 16 }}
          onClick={() => navigate({ view: 'team', projectId: p.def.id })}
          title={isAgent ? 'Group chat with this employee and their team' : 'Group chat with this project’s team'}
        >
          <span className="conv-avatar" style={{ background: isAgent ? p.def.color : 'transparent', borderColor: p.def.color }}>{isAgent ? p.def.generalist.emoji : '▦'}</span>
          <span className="conv-main">
            <span className="conv-name">{label ?? (isAgent ? p.def.generalist.name : p.def.name)}</span>
            <span className="conv-sub">{isAgent ? p.agents[0].role : `Project · led by ${p.def.generalist.name}`}</span>
          </span>
          {busy(p) && <span className="conv-busy" title="Working">●</span>}
          {lastAt.has(`group:${p.def.id}`) && <span className="conv-dot" />}
        </button>
        {open &&
          p.agents.map((a) => (
            <button
              key={a.id}
              className={`conv member ${activeAgent === a.id ? 'active' : ''}`}
              style={{ paddingLeft: 26 + depth * 16 }}
              onClick={() => navigate({ view: 'team', projectId: p.def.id, agentId: a.id })}
              title={`Direct chat with ${a.name}`}
            >
              <span className="conv-avatar small" style={{ background: a.color }}>{a.emoji}</span>
              <span className="conv-main">
                <span className="conv-name">{a.name}</span>
                <span className="conv-sub">{a.kind === 'generalist' ? (isAgent ? 'Direct chat' : 'Lead') : a.role}</span>
              </span>
            </button>
          ))}
      </>
    );
  };

  const subtree = (p: ResolvedProject, depth: number): React.ReactNode =>
    p.tree.childIds.map((id) => {
      const c = byId.get(id);
      return c ? (
        <div key={id}>
          <TeamItem p={c} depth={depth} />
          {subtree(c, depth + 1)}
        </div>
      ) : null;
    });

  return (
    <nav className="sidebar" aria-label="Conversations">
      <button className={`conv chief ${route.view === 'hall' ? 'active' : ''}`} onClick={() => navigate({ view: 'hall' })}>
        <span className="conv-avatar" style={{ background: '#f5c451' }}>🗂️</span>
        <span className="conv-main">
          <span className="conv-name">Chief of Staff</span>
          <span className="conv-sub">Ask for anything</span>
        </span>
        {pending > 0 && <span className="badge" title="Waiting for your approval">{pending}</span>}
      </button>

      <div className="seg" role="tablist" aria-label="Group by">
        <button role="tab" aria-selected={grouping === 'employee'} className={grouping === 'employee' ? 'active' : ''} onClick={() => setG('employee')}>By employee</button>
        <button role="tab" aria-selected={grouping === 'project'} className={grouping === 'project' ? 'active' : ''} onClick={() => setG('project')}>By project</button>
      </div>

      {grouping === 'employee' ? (
        <>
          <h4>Employees</h4>
          {employees.length === 0 && <p className="muted small pad">None yet. Ask the Chief of Staff to hire one, e.g. “I need an executive assistant”.</p>}
          {employees.map((e) => (
            <div key={e.def.id}>
              <TeamItem p={e} />
              {subtree(e, 1)}
            </div>
          ))}
          {projects.some((p) => !p.tree.parentId) && <h4>Project leads</h4>}
          {projects
            .filter((p) => !p.tree.parentId)
            .map((p) => (
              <div key={p.def.id}>
                <TeamItem p={p} label={`${p.def.generalist.name}`} />
                {subtree(p, 1)}
              </div>
            ))}
        </>
      ) : (
        <>
          <h4>Projects</h4>
          {projects.length === 0 && <p className="muted small pad">No projects yet.</p>}
          {projects
            .filter((p) => !p.tree.parentId || byId.get(p.tree.parentId)?.def.kind === 'agent')
            .map((p) => (
              <div key={p.def.id}>
                <TeamItem p={p} />
                {p.tree.parentId && <div className="conv-owner muted small">owned by {byId.get(p.tree.parentId)?.def.generalist.name}</div>}
                {subtree(p, 1)}
              </div>
            ))}
          {employees.length > 0 && <h4>Employees</h4>}
          {employees.map((e) => (
            <TeamItem key={e.def.id} p={e} />
          ))}
        </>
      )}
    </nav>
  );
}

// ---------------------------------------------------------------- chat

function useNames(workforce: Workforce) {
  return useMemo(() => {
    const m = new Map<string, { name: string; emoji: string; color: string }>();
    for (const p of workforce.projects) for (const a of p.agents) m.set(`${p.def.id}/${a.id}`, { name: a.name, emoji: a.emoji, color: a.color });
    m.set('user', { name: 'You', emoji: '🙂', color: '#3a4270' });
    m.set('chief-of-staff', { name: 'Chief of Staff', emoji: '🗂️', color: '#f5c451' });
    m.set('system', { name: 'Guildhall', emoji: '🏛️', color: '#2a3158' });
    return m;
  }, [workforce]);
}

const SUGGESTIONS = [
  'I need an executive assistant to manage my email and calendar',
  'Connect my Gmail and let my EA read it',
  'Set up a Telegram bot so I can reach my team from my phone',
  'What’s waiting for me today?',
];

function ChatPane({
  thread,
  workforce,
  project,
  agentId,
  navigate,
  approvals,
  reloadApprovals,
}: {
  thread: string;
  workforce: Workforce;
  project: ResolvedProject | null;
  agentId?: string;
  navigate: (r: Route) => void;
  approvals: ApprovalLite[];
  reloadApprovals: () => void;
}) {
  const { messages, error } = useThread(thread);
  const names = useNames(workforce);
  const live = useLive((s) => s.agents);
  const chiefThinking = useChiefThinking();
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a promise from scrollIntoView, which React would treat as a cleanup.
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, chiefThinking]);

  const agent = project && agentId ? project.agents.find((a) => a.id === agentId) : undefined;
  const isHall = thread === 'hall';
  const title = isHall ? 'Chief of Staff' : agent ? agent.name : project ? (project.def.kind === 'agent' ? `${project.def.generalist.name} & team` : project.def.name) : 'Unknown conversation';
  const subtitle = isHall
    ? 'Tell me what you need. I set things up and hand work to the right people.'
    : agent
      ? `Direct chat · ${agent.role}`
      : project
        ? `Group chat · ${project.agents.map((a) => a.name).join(', ')}. Messages go to ${project.def.generalist.name} unless you @mention someone.`
        : '';
  const workingAgents = project
    ? project.agents.filter((a) => (!agentId || a.id === agentId) && ['thinking', 'working', 'talking'].includes(live[agentKey(project.def.id, a.id)]?.status ?? ''))
    : [];

  const send = async (text = draft) => {
    if (!text.trim()) return;
    setSendError(null);
    setDraft('');
    try {
      await postMessage(thread, text.trim());
    } catch (e) {
      setSendError((e as Error).message);
      setDraft(text);
    }
  };

  return (
    <section className="chat" aria-label={title}>
      <header className="chat-head">
        <div>
          <strong>{title}</strong>
          <div className="muted small">{subtitle}</div>
        </div>
        {project && agentId && (
          <button className="ghost" onClick={() => navigate({ view: 'team', projectId: project.def.id })}>Open group chat</button>
        )}
      </header>
      <div className="chat-scroll">
        {error && <div className="result err">{error}</div>}
        {!messages.length && isHall && (
          <div className="chat-empty">
            <p>Hi! I’m your Chief of Staff. Tell me what you need and I’ll set it up: hire employees, start projects, connect your accounts, and hand out work.</p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => send(s)}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {!messages.length && !isHall && <p className="muted chat-empty">No messages yet. Say hello, or give {agent?.name ?? project?.def.generalist.name ?? 'them'} something to do.</p>}
        {messages.map((m, i) => (
          <MessageRow key={m.id} m={m} prev={messages[i - 1]} names={names} approvals={approvals} reloadApprovals={reloadApprovals} />
        ))}
        {isHall && chiefThinking && <LiveWork agentKeyStr={CHIEF_KEY} who={names.get('chief-of-staff')!} />}
        {project &&
          workingAgents.map((a) => <LiveWork key={a.id} agentKeyStr={agentKey(project.def.id, a.id)} who={names.get(agentKey(project.def.id, a.id))!} activity={live[agentKey(project.def.id, a.id)]?.activity} />)}
        <div ref={endRef} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          value={draft}
          rows={2}
          placeholder={isHall ? 'Ask the Chief of Staff…' : agent ? `Message ${agent.name}…` : `Message the team (use @name to pick someone)…`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="primary-sm" type="submit" disabled={!draft.trim()}>Send</button>
        {sendError && <div className="result err">{sendError}</div>}
      </form>
    </section>
  );
}

function MessageRow({
  m,
  prev,
  names,
  approvals,
  reloadApprovals,
}: {
  m: ChatMessage;
  prev?: ChatMessage;
  names: Map<string, { name: string; emoji: string; color: string }>;
  approvals: ApprovalLite[];
  reloadApprovals: () => void;
}) {
  const who = names.get(m.from) ?? { name: m.from, emoji: '🤖', color: '#2a3158' };
  const grouped = prev && prev.from === m.from && m.at - prev.at < 120_000 && prev.kind === m.kind;
  const to = m.to.filter((t) => t !== 'user').map((t) => names.get(t)?.name ?? t);
  const mine = m.from === 'user';
  return (
    <div className={`msg kind-${m.kind} ${mine ? 'mine' : ''} ${grouped ? 'grouped' : ''}`}>
      {!grouped && (
        <div className="msg-head">
          <span className="msg-avatar" style={{ background: who.color }}>{who.emoji}</span>
          <strong>{who.name}</strong>
          {m.kind === 'task' && to.length > 0 && <span className="muted small">→ {to.join(', ')} · hand-off</span>}
          {m.kind === 'message' && mine && to.length > 0 && m.thread.startsWith('group:') && <span className="muted small">→ {to.join(', ')}</span>}
          <time className="muted small">{new Date(m.at).toLocaleString([], { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' })}</time>
        </div>
      )}
      <div className="msg-body">
        {m.steps && m.steps.length > 0 && <ProcessSummary steps={m.steps} />}
        {m.kind === 'approval' ? (
          <ApprovalCard m={m} approval={approvals.find((a) => a.id === m.approvalId)} reload={reloadApprovals} />
        ) : mine ? (
          <p className="plain">{m.text}</p>
        ) : (
          <Markdown text={m.text} />
        )}
      </div>
    </div>
  );
}

/** An agent at work, step by step, like the CLI shows it. */
function LiveWork({ agentKeyStr, who, activity }: { agentKeyStr: string; who: { name: string; emoji: string; color: string }; activity?: string }) {
  const steps = useLiveSteps(agentKeyStr);
  const ref = useRef<HTMLDivElement>(null);
  const size = steps.length + (steps[steps.length - 1]?.text.length ?? 0);
  useEffect(() => {
    // Follow along as it works, unless you've scrolled up to read something.
    const box = ref.current?.closest('.chat-scroll');
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight;
  }, [size]);
  return (
    <div className="msg live-work" ref={ref}>
      <div className="msg-head">
        <span className="msg-avatar" style={{ background: who.color }}>{who.emoji}</span>
        <strong>{who.name}</strong>
        <span className="muted small"><span className="spin" /> {activity ?? 'working'}</span>
      </div>
      <div className="msg-body">{steps.length ? <Process steps={steps} live /> : <div className="muted small">Starting…</div>}</div>
    </div>
  );
}

function ApprovalCard({ m, approval, reload }: { m: ChatMessage; approval?: ApprovalLite; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const decide = async (decision: 'once' | 'always' | 'deny') => {
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/approvals/${m.approvalId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision }) });
    if (!res.ok) setErr((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
    setBusy(false);
    reload();
  };
  const [summary, ...rest] = m.text.split('\n\n');
  const twoStep = approval?.kind === 'action' || approval?.kind === 'read';
  return (
    <div className="approval-card">
      <div className="approval-kind">✋ Needs your approval</div>
      <div className="approval-summary">{summary}</div>
      {rest.length > 0 && <div className="approval-details">{rest.join('\n\n')}</div>}
      {!approval || approval.status === 'pending' ? (
        <div className="approval-actions">
          <button disabled={busy} onClick={() => decide('deny')}>Deny</button>
          {twoStep ? (
            <>
              <button disabled={busy} onClick={() => decide('once')}>Allow once</button>
              <button disabled={busy} className="primary-sm" onClick={() => decide('always')}>Always allow</button>
            </>
          ) : (
            <button disabled={busy} className="primary-sm" onClick={() => decide('once')}>Approve</button>
          )}
        </div>
      ) : (
        <div className={`small ${approval.status === 'approved' ? 'ok' : 'warn'}`}>
          {approval.status === 'approved' ? (approval.decision === 'always' ? 'Always allowed' : 'Approved') : 'Denied'}
          {approval.result ? ` → ${approval.result}` : ''}
        </div>
      )}
      {err && <div className="result err">{err}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- right pane

function RightPane({
  workforce,
  project,
  agentId,
  runtime,
  navigate,
}: {
  workforce: Workforce;
  project: ResolvedProject | null;
  agentId?: string;
  runtime: AgentRuntime;
  navigate: (r: Route) => void;
}) {
  const [tab, setTab] = useState<'map' | 'data' | 'profile'>('map');
  // The profile tab shows the agent you're chatting with (or the team's lead); no separate chat box there.
  const profileRuntime = useMemo(() => ({ name: runtime.name, start() {}, stop() {}, subscribe: () => () => {} }), [runtime.name]);
  return (
    <aside className="rightpane">
      <div className="seg tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'map'} className={tab === 'map' ? 'active' : ''} onClick={() => setTab('map')}>Map</button>
        <button role="tab" aria-selected={tab === 'data'} className={tab === 'data' ? 'active' : ''} disabled={!project} onClick={() => setTab('data')}>Tasks & data</button>
        <button role="tab" aria-selected={tab === 'profile'} className={tab === 'profile' ? 'active' : ''} disabled={!project} onClick={() => setTab('profile')}>Profile</button>
      </div>
      <div className="rightpane-body">
        {tab === 'map' || !project ? (
          project ? (
            <ProjectView
              key={project.def.id}
              project={project}
              selectedAgent={agentId ?? null}
              onSelectAgent={(id) => navigate(id ? { view: 'team', projectId: project.def.id, agentId: id } : { view: 'team', projectId: project.def.id })}
            />
          ) : (
            <WorldView workforce={workforce} onOpenProject={(id) => navigate({ view: 'team', projectId: id })} />
          )
        ) : tab === 'data' ? (
          <DataView project={project} />
        ) : (
          <Inspector
            workforce={workforce}
            project={project}
            agentId={agentId ?? 'generalist'}
            runtime={profileRuntime}
            onOpenProject={(id) => navigate({ view: 'team', projectId: id })}
          />
        )}
      </div>
    </aside>
  );
}
