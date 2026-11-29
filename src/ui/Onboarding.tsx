/**
 * First-run setup for a new user's workforce: connect AI tools, describe the
 * first project (the generalist owns it), and pick starter specialists from
 * the demo library. Everything is written as normal YAML into workforce/.
 */
import { useState } from 'react';
import { api } from '../core/api';
import type { Specialist } from '../core/schema';
import { buildStarterProject, specialistsToCopy, StarterPick } from '../core/starter';
import { ChiefOfStaff } from './ChiefOfStaff';
import { ProvidersEditor } from './ProvidersEditor';

interface Props {
  /** Specialists the user can start from (the demo library). */
  library: Map<string, Specialist>;
  onOpenDemo: () => void;
}

const STEPS = ['Welcome', 'AI tools', 'Plan', 'Team', 'Create'];
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export function Onboarding({ library, onOpenDemo }: Props) {
  const [step, setStep] = useState(0);
  // Default path: describe a goal and let the Chief of Staff propose the workforce.
  const [planWithChief, setPlanWithChief] = useState(true);
  const [project, setProject] = useState({ name: '', summary: '', spec: '', generalist: '', goals: '' });
  const [team, setTeam] = useState<StarterPick[]>([]);
  const [status, setStatus] = useState<{ busy: boolean; log: string[]; error?: string }>({ busy: false, log: [] });

  const set = (k: keyof typeof project) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setProject({ ...project, [k]: e.target.value });

  // Only offer "top-level" specialists; sub-team members come along automatically.
  const subMembers = new Set([...library.values()].flatMap((s) => s.subteam));
  const offer = [...library.values()].filter((s) => !subMembers.has(s.id));

  const togglePick = (template: string, variant?: string) => {
    const has = team.some((t) => t.template === template && t.variant === variant);
    setTeam(has ? team.filter((t) => !(t.template === template && t.variant === variant)) : [...team, { template, variant }]);
  };

  async function create() {
    setStatus({ busy: true, log: [] });
    const log: string[] = [];
    try {
      for (const s of specialistsToCopy(team, library)) {
        const r = await api.createSpecialist(s);
        if (!r.ok && !/already exists/.test(r.error)) throw new Error(r.error);
        log.push(`Specialist: ${s.name}`);
        setStatus({ busy: true, log: [...log] });
      }
      const def = buildStarterProject({
        projectName: project.name,
        summary: project.summary,
        spec: project.spec,
        generalistName: project.generalist,
        goals: lines(project.goals),
        team,
      });
      const r = await api.createProject(def);
      if (!r.ok) throw new Error(r.error);
      log.push(`Project: ${def.name} (${r.file})`);
      setStatus({ busy: false, log: [...log] });
      // The dev server picks up the new files and reloads the map.
      // The conductor notices the new files and the map refreshes in place.
    } catch (e) {
      setStatus({ busy: false, log, error: (e as Error).message });
    }
  }

  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <ol className="stepper">
          {STEPS.map((s, i) => (
            <li key={s} className={i === step ? 'current' : i < step ? 'done' : ''}>{s}</li>
          ))}
        </ol>

        {step === 0 && (
          <section>
            <h2>Set up your workforce</h2>
            <p>Three steps and your agents are ready to work:</p>
            <ol className="intro-steps">
              <li><strong>Connect your AI tools:</strong> the Claude, ChatGPT, Cursor or Gemini subscriptions you already have.</li>
              <li><strong>Tell your Chief of Staff what you want to get done.</strong> It proposes the generalist who will run it and the specialists you need.</li>
              <li><strong>Review and accept.</strong> Or set everything up by hand; you can customise it all later.</li>
            </ol>
            <div className="wizard-nav">
              <button className="ghost" onClick={onOpenDemo}>Explore the demo first</button>
              <button className="primary-sm" onClick={() => setStep(1)}>Get started →</button>
            </div>
          </section>
        )}

        {step === 1 && (
          <section>
            <h2>Connect your AI tools</h2>
            <ProvidersEditor saveLabel="Save order" />
            <div className="wizard-nav">
              <button className="ghost" onClick={() => setStep(0)}>Back</button>
              <button className="primary-sm" onClick={() => setStep(2)}>Continue →</button>
            </div>
          </section>
        )}

        {step === 2 && planWithChief && (
          <section>
            <h2>Plan your first project</h2>
            <ChiefOfStaff mine={new Map()} library={library} />
            <div className="wizard-nav">
              <button className="ghost" onClick={() => setStep(1)}>Back</button>
              <button className="ghost" onClick={() => setPlanWithChief(false)}>Set it up by hand instead</button>
            </div>
          </section>
        )}

        {step === 2 && !planWithChief && (
          <section>
            <h2>Your first project</h2>
            <p><button className="ghost" onClick={() => setPlanWithChief(true)}>🗂️ Let the Chief of Staff plan it instead</button></p>
            <p className="muted">Every project has one generalist: the agent who knows this project inside out.</p>
            <label className="field"><span>Project name</span><input value={project.name} onChange={set('name')} placeholder="e.g. Harbor Bridge, Launch my podcast, Personal admin" autoFocus /></label>
            <label className="field"><span>One-line summary</span><input value={project.summary} onChange={set('summary')} /></label>
            <label className="field"><span>Specification</span><textarea rows={5} value={project.spec} onChange={set('spec')} placeholder="Scope, constraints, budget, deadlines… The generalist owns this." /></label>
            <div className="row">
              <label className="field"><span>Generalist name</span><input value={project.generalist} onChange={set('generalist')} placeholder={project.name ? `${project.name} Lead` : 'Project Lead'} /></label>
            </div>
            <label className="field"><span>Goals</span><textarea rows={3} value={project.goals} onChange={set('goals')} placeholder="One per line" /></label>
            <div className="wizard-nav">
              <button className="ghost" onClick={() => setStep(1)}>Back</button>
              <button className="primary-sm" disabled={!project.name.trim()} onClick={() => setStep(3)}>Continue →</button>
            </div>
          </section>
        )}

        {step === 3 && (
          <section>
            <h2>Pick your specialists</h2>
            <p className="muted">Reusable agents you can clone into any project. Leads bring their sub-team along. You can add your own later with ＋ Create.</p>
            <div className="picker-grid">
              {offer.map((s) => {
                const options: (string | undefined)[] = s.variants.length ? s.variants.map((v) => v.id) : [undefined];
                return options.map((variant) => {
                  const v = s.variants.find((x) => x.id === variant);
                  const picked = team.some((t) => t.template === s.id && t.variant === variant);
                  return (
                    <button
                      key={`${s.id}@${variant ?? ''}`}
                      className={`pick ${picked ? 'picked' : ''}`}
                      onClick={() => togglePick(s.id, variant)}
                      aria-pressed={picked}
                    >
                      <span className="agent-avatar small" style={{ background: v?.color ?? s.color }}>{v?.emoji ?? s.emoji}</span>
                      <span className="pick-text">
                        <strong>{v?.name ?? s.name}</strong>
                        <span className="muted">{s.role}{s.subteam.length ? ` · leads ${s.subteam.length}` : ''}</span>
                        {v?.voice && <span className="muted small">Voice: {v.voice}</span>}
                      </span>
                    </button>
                  );
                });
              })}
            </div>
            <div className="wizard-nav">
              <button className="ghost" onClick={() => setStep(2)}>Back</button>
              <button className="primary-sm" onClick={() => setStep(4)}>{team.length ? `Continue with ${team.length} →` : 'Skip for now →'}</button>
            </div>
          </section>
        )}

        {step === 4 && (
          <section>
            <h2>Ready to create</h2>
            <ul className="summary-list">
              <li><strong>{project.name}</strong>, run by <strong>{project.generalist || `${project.name} Lead`}</strong></li>
              <li>{team.length ? `${team.length} specialist${team.length > 1 ? 's' : ''} (plus their sub-teams)` : 'No specialists yet'}</li>
              <li className="muted">Saved as YAML in <code>workforce/</code>. Commit it to keep it.</li>
            </ul>
            {status.log.length > 0 && <ul className="create-log">{status.log.map((l) => <li key={l}>✓ {l}</li>)}</ul>}
            {status.error && <div className="result err">{status.error}</div>}
            <div className="wizard-nav">
              <button className="ghost" onClick={() => setStep(3)} disabled={status.busy}>Back</button>
              <button className="primary-sm" onClick={create} disabled={status.busy}>{status.busy ? 'Creating…' : 'Create my workforce'}</button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
