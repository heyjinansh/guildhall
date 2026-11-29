/**
 * Ask the built-in Chief of Staff to plan a workforce for a goal, review the
 * proposal, and accept it. Nothing is written until the user accepts.
 */
import { useState } from 'react';
import { api } from '../core/api';
import { CHIEF_OF_STAFF, Plan, planToFiles } from '../core/planner';
import { PROVIDERS, ProviderId } from '../core/providers';
import type { Specialist } from '../core/schema';

interface Props {
  mine: Map<string, Specialist>;
  library: Map<string, Specialist>;
}

const EXAMPLES = ['Paint my house this spring', 'Launch a weekly podcast', 'Plan our wedding', 'Get my small business taxes in order'];
const SOURCE_LABEL = { existing: 'You have this', library: 'From the library', new: 'New: will be created' } as const;

export function ChiefOfStaff({ mine, library }: Props) {
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{ plan: Plan; provider: ProviderId } | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [created, setCreated] = useState<string[] | null>(null);

  async function ask() {
    setBusy(true);
    setError(null);
    setProposal(null);
    try {
      const res = await fetch('/api/runtime/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ goal }),
      });
      const json = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setProposal(json);
      setSkip(new Set());
    } catch (e) {
      setError((e as Error).message === 'Failed to fetch' ? 'Could not reach the local conductor. Is `npm run dev` running?' : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    const plan = { ...proposal.plan, specialists: proposal.plan.specialists.filter((s) => !skip.has(s.id)) };
    const { specialists, project, warnings } = planToFiles(plan, mine, library);
    const done: string[] = [...warnings.map((w) => `⚠ ${w}`)];
    try {
      for (const s of specialists) {
        const r = await api.createSpecialist(s);
        if (!r.ok && !/already exists/.test(r.error)) throw new Error(r.error);
        done.push(`Specialist: ${s.name}`);
      }
      const r = await api.createProject(project);
      if (!r.ok) throw new Error(r.error);
      done.push(`Project: ${project.name}`);
      setCreated(done);
      // The conductor notices the new files and the map refreshes in place.
    } catch (e) {
      setError((e as Error).message);
      setCreated(done);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cos">
      <div className="cos-head">
        <span className="agent-avatar">{CHIEF_OF_STAFF.emoji}</span>
        <div>
          <strong>{CHIEF_OF_STAFF.name}</strong>
          <div className="muted small">Tell me what you want to get done. I’ll propose the generalist and the specialists you need, reusing ones you already have.</div>
        </div>
      </div>
      <textarea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Paint my house this spring. Two storeys, about $8k, I want it done before June." />
      <div className="cos-examples">
        {EXAMPLES.map((ex) => (
          <button key={ex} className="ghost chip" onClick={() => setGoal(ex)}>{ex}</button>
        ))}
      </div>
      <button className="primary-sm" onClick={ask} disabled={busy || !goal.trim()}>
        {busy && !proposal ? 'Planning… (this can take a minute)' : proposal ? 'Ask again' : 'Plan my workforce'}
      </button>
      {error && <div className="result err">{error}</div>}

      {proposal && (
        <div className="proposal">
          <div className="muted small">Proposed using {PROVIDERS[proposal.provider].name}. Untick anything you don’t want.</div>
          <h3>Project</h3>
          <p><strong>{proposal.plan.project.name}</strong>{proposal.plan.project.summary && ` — ${proposal.plan.project.summary}`}</p>
          {proposal.plan.project.spec && <pre className="spec">{proposal.plan.project.spec}</pre>}
          <h3>Generalist</h3>
          <p>{proposal.plan.generalist.emoji} <strong>{proposal.plan.generalist.name}</strong>: owns the spec and keeps everyone aligned.</p>
          {proposal.plan.project.goals.length > 0 && <ul>{proposal.plan.project.goals.map((g) => <li key={g}>{g}</li>)}</ul>}
          <h3>Specialists</h3>
          <ul className="proposal-specialists">
            {proposal.plan.specialists.map((s) => {
              const known = mine.get(s.id) ?? library.get(s.id);
              const name = s.draft?.name ?? known?.name ?? s.id;
              return (
                <li key={s.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!skip.has(s.id)}
                      onChange={() => {
                        const next = new Set(skip);
                        next.has(s.id) ? next.delete(s.id) : next.add(s.id);
                        setSkip(next);
                      }}
                    />
                    <span>
                      {s.draft?.emoji ?? known?.emoji ?? '🤖'} <strong>{name}</strong>
                      {s.variant && <span className="tag">{s.variant}</span>}
                      <span className={`source source-${s.source}`}>{SOURCE_LABEL[s.source]}</span>
                      <div className="muted small">{s.reason}</div>
                      {s.draft && <div className="muted small">Role: {s.draft.role}{s.draft.skills.length ? ` · Skills: ${s.draft.skills.join(', ')}` : ''}</div>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <button className="primary-sm" onClick={accept} disabled={busy || !!created}>Create this workforce</button>
        </div>
      )}
      {created && <ul className="create-log">{created.map((l) => <li key={l}>{l.startsWith('⚠') ? l : `✓ ${l}`}</li>)}</ul>}
    </div>
  );
}
