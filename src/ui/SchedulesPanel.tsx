/**
 * Schedules: recurring tasks an agent runs on its own (e.g. a weekday-morning
 * inbox briefing), with the result sent to your phone.
 */
import { useEffect, useMemo, useState } from 'react';
import { nextRun, parseEvery, Schedule } from '../core/schedules';
import { slug } from '../core/starter';
import type { Workforce } from '../core/workforce';

interface RunRecord {
  trigger: 'schedule' | 'manual';
  start: string;
  end: string;
  ok: boolean;
  provider?: string;
  result: string;
  delivered?: string[];
}

interface Item extends Schedule {
  agentName?: string;
  problems: string[];
  nextRun: string | null;
  running: boolean;
  lastRun: RunRecord | null;
  lastSkip: { skipped: number; missed: string[]; at: string } | null;
}

interface Bot {
  id: string;
  name: string;
  kind: string;
  allowFrom?: number[];
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j as T;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const EXAMPLE = {
  name: 'Morning inbox briefing',
  every: 'weekdays 7:30',
  prompt:
    'Check every inbox you can read for what arrived since yesterday morning. List only what needs me, most important first: who it is from, what they want, and by when. Then one line for anything I can safely ignore. Keep it short enough to read on my phone.',
};

export function SchedulesPanel({ workforce, onClose }: { workforce: Workforce; onClose: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<Schedule> | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    api<{ schedules: Item[]; errors: string[] }>('/api/schedules/')
      .then((d) => {
        setItems(d.schedules);
        setErrors(d.errors);
        setError(null);
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
    api<{ connections: Bot[] }>('/api/connections/')
      .then((d) => setBots(d.connections.filter((c) => c.kind === 'telegram')))
      .catch(() => {});
  }, []);
  // Keep "running…" and the last result fresh while the panel is open.
  useEffect(() => {
    const t = setInterval(load, items?.some((i) => i.running) ? 2000 : 15000);
    return () => clearInterval(t);
  }, [items]);

  const agents = useMemo(
    () => workforce.projects.map((p) => ({ id: p.def.id, name: p.def.name, agents: p.agents.map((a) => ({ id: a.id, name: a.name })) })),
    [workforce],
  );

  const save = async (s: Schedule) => {
    await api('/api/schedules/', { method: 'POST', body: JSON.stringify(s) });
    load();
  };
  const runNow = async (s: Item) => {
    try {
      await api(`/api/schedules/${s.id}/run`, { method: 'POST' });
      setOpen(s.id);
    } catch (e) {
      setError((e as Error).message);
    }
    load();
  };
  const remove = async (s: Item) => {
    if (!confirm(`Delete the schedule “${s.name}”? Its past runs stay in the log.`)) return;
    await api(`/api/schedules/${s.id}`, { method: 'DELETE' }).catch((e) => setError(e.message));
    load();
  };
  const strip = (s: Item): Schedule => ({ id: s.id, name: s.name, project: s.project, agent: s.agent, prompt: s.prompt, every: s.every, enabled: s.enabled, deliver: s.deliver });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Schedules">
        <header>
          <strong>⏰ Schedules</strong>
          <button className="ghost" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="modal-body">
          <p className="muted">
            Tasks your agents run on their own, at times you choose (this Mac’s time). Runs missed while the Mac was asleep or Guildhall
            was closed are skipped, not run all at once later.
          </p>
          {error && <div className="result err">{error}</div>}
          {errors.length ? <div className="result err">{errors.join('\n')}</div> : null}

          {editing ? (
            <ScheduleForm
              initial={editing}
              agents={agents}
              bots={bots}
              taken={(items ?? []).map((i) => i.id)}
              onCancel={() => setEditing(null)}
              onSave={async (s) => {
                await save(s);
                setEditing(null);
              }}
            />
          ) : (
            <>
              <ul className="conn-list">
                {items?.map((s) => (
                  <li key={s.id} className="conn">
                    <div className="conn-head">
                      <span className="conn-emoji">⏰</span>
                      <div className="conn-title">
                        <strong>{s.name}</strong>{' '}
                        <span className="muted small">
                          · {s.every} · {s.agentName ?? s.agent} <code>{s.project}/{s.agent}</code>
                        </span>
                        <div className="small">
                          {s.running ? (
                            <span className="ok">Running now…</span>
                          ) : s.enabled ? (
                            s.nextRun ? <span>Next: {when(s.nextRun)}</span> : <span className="warn">Never runs (check the time)</span>
                          ) : (
                            <span className="muted">Off</span>
                          )}
                          {s.deliver.length > 0 && <span className="muted"> · sent to {s.deliver.map((d) => bots.find((b) => b.id === d)?.name ?? d).join(', ')}</span>}
                        </div>
                        {s.problems.map((p) => (
                          <div key={p} className="small warn">⚠️ {p}</div>
                        ))}
                      </div>
                      <div className="row-gap">
                        <label className="switch" title={s.enabled ? 'Turn off' : 'Turn on'}>
                          <input type="checkbox" checked={s.enabled} onChange={(e) => save({ ...strip(s), enabled: e.target.checked }).catch((err) => setError(err.message))} /> On
                        </label>
                        <button className="primary-sm" disabled={s.running} onClick={() => runNow(s)}>Run now</button>
                        <button onClick={() => setEditing(strip(s))}>Edit</button>
                        <button onClick={() => remove(s)}>Delete</button>
                      </div>
                    </div>
                    {s.lastSkip && (
                      <div className="small muted conn-meta">
                        Skipped {s.lastSkip.skipped} missed run(s) on {when(s.lastSkip.at)} (Guildhall was off or the Mac was asleep).
                      </div>
                    )}
                    {s.lastRun && (
                      <div className="small conn-meta">
                        <button className="linklike" onClick={() => setOpen(open === s.id ? null : s.id)}>
                          {open === s.id ? '▾' : '▸'} Last run {when(s.lastRun.start)}: {s.lastRun.ok ? '✓' : '✗ failed'}
                          {s.lastRun.trigger === 'manual' ? ' (run by you)' : ''}
                        </button>
                      </div>
                    )}
                    {s.lastRun && open === s.id && (
                      <div className={`result small ${s.lastRun.ok ? '' : 'err'}`}>
                        {s.lastRun.result}
                        {s.lastRun.delivered?.length ? `\n\n— ${s.lastRun.delivered.join('\n— ')}` : ''}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {items && !items.length && <p>No schedules yet. A morning briefing is a good first one.</p>}
              <div className="row-gap" style={{ marginTop: 12 }}>
                <button className="primary-sm" disabled={!agents.length} onClick={() => setEditing({})}>＋ Schedule</button>
                {items && !items.length && agents.length > 0 && <button onClick={() => setEditing({ ...EXAMPLE, deliver: bots.slice(0, 1).map((b) => b.id) })}>＋ Morning inbox briefing</button>}
                {!agents.length && <span className="small muted">Create a project first; schedules run on one of its agents.</span>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ScheduleForm({
  initial,
  agents,
  bots,
  taken,
  onCancel,
  onSave,
}: {
  initial: Partial<Schedule>;
  agents: { id: string; name: string; agents: { id: string; name: string }[] }[];
  bots: Bot[];
  taken: string[];
  onCancel: () => void;
  onSave: (s: Schedule) => Promise<void>;
}) {
  const isNew = !initial.id;
  const [name, setName] = useState(initial.name ?? '');
  const [id, setId] = useState(initial.id ?? '');
  const [agent, setAgent] = useState(initial.project && initial.agent ? `${initial.project}/${initial.agent}` : agents[0] ? `${agents[0].id}/generalist` : '');
  const [prompt, setPrompt] = useState(initial.prompt ?? '');
  const [every, setEvery] = useState(initial.every ?? 'weekdays 7:30');
  const [deliver, setDeliver] = useState<string[]>(initial.deliver ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const effectiveId = isNew ? id || slug(name) : initial.id!;
  const preview = useMemo(() => {
    try {
      const spec = parseEvery(every);
      const out: Date[] = [];
      for (let d = nextRun(spec, new Date()); d && out.length < 3; d = nextRun(spec, d)) out.push(d);
      return { ok: true, text: out.length ? `Next: ${out.map((d) => when(d.toISOString())).join(' · ')}` : 'This never comes round.' };
    } catch (e) {
      return { ok: false, text: (e as Error).message };
    }
  }, [every]);

  const submit = async () => {
    setError(null);
    if (!effectiveId) return setError('Give it a name.');
    if (isNew && taken.includes(effectiveId)) return setError(`A schedule with id ${effectiveId} already exists.`);
    if (!prompt.trim()) return setError('Say what the agent should do each time.');
    const [project, agentId] = agent.split('/');
    setSaving(true);
    try {
      await onSave({ id: effectiveId, name: name.trim() || effectiveId, project, agent: agentId, prompt: prompt.trim(), every: every.trim(), enabled: initial.enabled ?? true, deliver });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="conn-form">
      <h3>⏰ {isNew ? 'New' : 'Edit'} schedule</h3>
      <div className="row">
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning inbox briefing" />
        </label>
        <label className="field">
          <span>Id {isNew ? '' : '(fixed)'}</span>
          <input value={effectiveId} disabled={!isNew} onChange={(e) => setId(slug(e.target.value))} />
        </label>
      </div>
      <label className="field">
        <span>Agent</span>
        <select value={agent} onChange={(e) => setAgent(e.target.value)}>
          {agents.map((p) => (
            <optgroup key={p.id} label={p.name}>
              {p.agents.map((a) => (
                <option key={a.id} value={`${p.id}/${a.id}`}>{a.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="field">
        <span>What to do each time</span>
        <textarea rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Summarise what in my inboxes needs me, most important first." />
      </label>
      <label className="field">
        <span>When</span>
        <input value={every} onChange={(e) => setEvery(e.target.value)} placeholder="weekdays 7:30" />
        <small>
          e.g. <code>weekdays 7:30</code>, <code>daily 18:00</code>, <code>mondays 9:00</code>, <code>every 2h</code>, or a cron line like <code>0 7 * * 1-5</code>
        </small>
        <small className={preview.ok ? '' : 'warn'}>{preview.text}</small>
      </label>
      <div className="field">
        <span>Send the result to</span>
        {bots.length ? (
          bots.map((b) => (
            <label key={b.id} className="check">
              <input type="checkbox" checked={deliver.includes(b.id)} onChange={() => setDeliver((d) => (d.includes(b.id) ? d.filter((x) => x !== b.id) : [...d, b.id]))} /> 💬 {b.name}
              {!b.allowFrom?.length && <span className="small warn"> (nobody paired yet)</span>}
            </label>
          ))
        ) : (
          <small>Add a Telegram bot in 🔌 Connections to get results on your phone. Until then, results show here.</small>
        )}
      </div>
      {error && <div className="result err">{error}</div>}
      <div className="row-gap" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary-sm" disabled={saving || !preview.ok} onClick={submit}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  );
}
