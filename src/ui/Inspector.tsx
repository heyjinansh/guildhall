import { useState } from 'react';
import type { AgentRuntime, RuntimeEvent } from '../runtime/types';
import type { ResolvedProject, Workforce } from '../core/workforce';
import { agentKey, learningKey, useLive } from '../state/store';
import { CHANNEL_COLORS } from './colors';

interface Props {
  workforce: Workforce;
  project: ResolvedProject | null;
  agentId: string | null;
  runtime: AgentRuntime;
}

export function Inspector({ workforce, project, agentId, runtime }: Props) {
  const log = useLive((s) => s.log);
  const learnings = useLive((s) => s.learnings);
  const live = useLive((s) => s.agents);
  const [draft, setDraft] = useState('');

  const agent = project && agentId ? project.agents.find((a) => a.id === agentId) : null;

  if (!project) {
    return (
      <aside className="inspector">
        <h2>World</h2>
        <p className="muted">Click a project to enter it. Drag to pan, scroll to zoom.</p>
        <EventLog events={log} workforce={workforce} />
      </aside>
    );
  }

  if (!agent) {
    return (
      <aside className="inspector">
        <h2>{project.def.name}</h2>
        <p className="muted">{project.def.summary}</p>
        {project.def.spec && (
          <Section title="Specification">
            <pre className="spec">{project.def.spec}</pre>
          </Section>
        )}
        <EventLog events={log.filter((e) => 'projectId' in e && e.projectId === project.def.id)} workforce={workforce} />
      </aside>
    );
  }

  const tpl = agent.templateId ? workforce.specialists.get(agent.templateId) : undefined;
  const variant = tpl && agent.variantId ? tpl.variants.find((v) => v.id === agent.variantId) : undefined;
  const st = live[agentKey(project.def.id, agent.id)];
  const baseLearn = tpl ? [...(learnings[tpl.id] ?? []).map((l) => l.text), ...tpl.improvement.learnings] : [];
  const varLearn =
    tpl && variant ? [...(learnings[learningKey(tpl.id, variant.id)] ?? []).map((l) => l.text), ...variant.improvement.learnings] : [];
  const channels = project.channels.filter((c) => c.from === agent.id || c.to === agent.id);
  const mine = log.filter(
    (e) => 'projectId' in e && e.projectId === project.def.id && ((e.type === 'status' && e.agentId === agent.id) || (e.type === 'message' && (e.from === agent.id || e.to === agent.id))),
  );

  return (
    <aside className="inspector">
      <div className="agent-head">
        <span className="agent-avatar" style={{ background: agent.color }}>
          {agent.emoji}
        </span>
        <div>
          <h2>{agent.name}</h2>
          <div className="muted">
            {agent.role}
            {tpl && (
              <>
                {' · '}clone of <code>{tpl.id}</code>
                {variant && (
                  <>
                    {' '}variant <code>{variant.id}</code>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className={`pill status-${st?.status ?? 'idle'}`}>
        {st?.status ?? 'idle'}
        {st?.activity ? ` — ${st.activity}` : ''}
      </div>

      {agent.kind === 'generalist' && (
        <>
          <Section title="Goals">
            <ul>{project.def.generalist.goals.map((g) => <li key={g}>{g}</li>)}</ul>
          </Section>
          <Section title="Domain knowledge">
            <ul>{project.def.generalist.knowledge.map((g) => <li key={g}><code>{g}</code></li>)}</ul>
          </Section>
        </>
      )}

      {agent.voice && (
        <Section title="Voice">
          <p>{agent.voice}</p>
        </Section>
      )}
      {agent.skills.length > 0 && (
        <Section title="Skills">
          <div className="tags">{agent.skills.map((s) => <span key={s} className="tag">{s}</span>)}</div>
        </Section>
      )}
      {tpl && (
        <Section title={`Learnings — ${tpl.id} (shared by every clone)`}>
          {baseLearn.length ? <ul>{baseLearn.slice(0, 6).map((l, i) => <li key={i}>{l}</li>)}</ul> : <p className="muted">None yet.</p>}
        </Section>
      )}
      {variant && (
        <Section title={`Learnings — ${variant.id} variant only`}>
          {varLearn.length ? <ul>{varLearn.slice(0, 6).map((l, i) => <li key={i}>{l}</li>)}</ul> : <p className="muted">None yet.</p>}
        </Section>
      )}
      <Section title="Channels">
        <ul className="channels">
          {channels.map((c) => (
            <li key={c.id}>
              <span className="dot" style={{ background: CHANNEL_COLORS[c.carries] }} />
              {c.from === agent.id ? `→ ${c.to}` : `← ${c.from}`} <span className="muted">({c.carries})</span>
            </li>
          ))}
        </ul>
      </Section>
      {runtime.instruct && (
        <form
          className="instruct"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            runtime.instruct!(project.def.id, agent.id, draft.trim());
            setDraft('');
          }}
        >
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Instruct ${agent.name}…`} />
        </form>
      )}
      <EventLog events={mine} workforce={workforce} />
    </aside>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function EventLog({ events }: { events: RuntimeEvent[]; workforce: Workforce }) {
  return (
    <Section title="Activity">
      <ol className="log">
        {events.slice(0, 40).map((e, i) => (
          <li key={i}>
            <time>{new Date(e.at).toLocaleTimeString()}</time> {describe(e)}
          </li>
        ))}
      </ol>
    </Section>
  );
}

function describe(e: RuntimeEvent) {
  switch (e.type) {
    case 'status':
      return `${e.agentId} is ${e.status}${e.activity ? ` — ${e.activity}` : ''}`;
    case 'message':
      return `${e.from} → ${e.to} [${e.kind}] ${e.text}`;
    case 'learning':
      return `📚 ${e.variantId ? `${e.templateId}@${e.variantId}` : e.templateId} learned: ${e.text}`;
  }
}
