/** A team's shared data as tables: tasks (editable), contacts and notes. */
import { useEffect, useState } from 'react';
import type { ResolvedProject } from '../../core/workforce';
import { Markdown } from '../Markdown';

interface Task {
  id: string;
  projectId: string;
  title: string;
  details: string;
  status: string;
  priority: number;
  owner: string | null;
  due: string | null;
}
interface Contact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  organization: string | null;
  notes: string;
}
interface Note {
  id: string;
  kind: string;
  title: string;
  body: string;
  createdAt: number;
  createdBy: string;
}

const STATUSES = ['open', 'in_progress', 'waiting', 'done', 'dropped'];
const PRIORITY = ['', 'Urgent', 'High', 'Normal', 'Low'];

export function DataView({ project }: { project: ResolvedProject }) {
  const [data, setData] = useState<{ tasks: Task[]; contacts: Contact[]; notes: Note[] } | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    fetch(`/api/data/${project.def.id}${showDone ? '?done=1' : ''}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000); // agents add tasks while you watch
    return () => clearInterval(t);
  }, [project.def.id, showDone]);

  const update = async (id: string, patch: Partial<Task>) => {
    await fetch(`/api/data/${project.def.id}/tasks/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    void load();
  };
  const add = async () => {
    if (!title.trim()) return;
    await fetch(`/api/data/${project.def.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
    setTitle('');
    void load();
  };
  const nameOf = (owner: string | null) => (owner === 'user' ? 'You' : (project.agents.find((a) => a.id === owner)?.name ?? owner ?? '—'));

  if (error) return <div className="result err">{error}</div>;
  if (!data) return <p className="muted pad">Loading…</p>;
  return (
    <div className="dataview">
      <section>
        <h3>
          Tasks <span className="muted small">({data.tasks.length})</span>
          <label className="check small" style={{ float: 'right', marginTop: 0 }}>
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> show finished
          </label>
        </h3>
        <form
          className="row-gap"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input className="grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task…" />
          <button type="submit" disabled={!title.trim()}>Add</button>
        </form>
        {data.tasks.length === 0 ? (
          <p className="muted small">No tasks yet. Agents add them here as they work.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Task</th><th>Priority</th><th>Owner</th><th>Due</th><th>Status</th></tr>
            </thead>
            <tbody>
              {data.tasks.map((t) => (
                <tr key={t.id} className={`st-${t.status}`}>
                  <td title={t.details}>{t.title}{t.projectId !== project.def.id && <span className="muted small"> · {t.projectId}</span>}</td>
                  <td>
                    <select value={t.priority} onChange={(e) => update(t.id, { priority: Number(e.target.value) })}>
                      {[1, 2, 3, 4].map((p) => <option key={p} value={p}>{PRIORITY[p]}</option>)}
                    </select>
                  </td>
                  <td>{nameOf(t.owner)}</td>
                  <td>{t.due ?? ''}</td>
                  <td>
                    <select value={t.status} onChange={(e) => update(t.id, { status: e.target.value })}>
                      {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h3>Contacts <span className="muted small">({data.contacts.length})</span></h3>
        {data.contacts.length === 0 ? (
          <p className="muted small">None yet.</p>
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Organisation</th><th>Notes</th></tr></thead>
            <tbody>
              {data.contacts.map((c) => (
                <tr key={c.id}><td>{c.name}</td><td>{c.email}</td><td>{c.organization}</td><td>{c.notes}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h3>Notes & decisions <span className="muted small">({data.notes.length})</span></h3>
        {data.notes.length === 0 && <p className="muted small">None yet.</p>}
        {data.notes.map((n) => (
          <details key={n.id} className="note">
            <summary><span className={`tag kind-${n.kind}`}>{n.kind}</span> {n.title} <span className="muted small">· {new Date(n.createdAt).toLocaleDateString()}</span></summary>
            <Markdown text={n.body} />
          </details>
        ))}
      </section>
    </div>
  );
}
