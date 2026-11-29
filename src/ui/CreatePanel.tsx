import { useState } from 'react';
import { api, CreateResult } from '../core/api';
import type { Workforce } from '../core/workforce';
import type { Specialist } from '../core/schema';
import { ChiefOfStaff } from './ChiefOfStaff';

type Tab = 'chief' | 'specialist' | 'variant' | 'project';

const slug = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const csv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

interface Props {
  workforce: Workforce;
  /** Starter library the Chief of Staff can copy from. */
  library: Map<string, Specialist>;
  onClose: () => void;
  initialTab?: Tab;
}

/** Create specialists, variants of specialists, and projects (with their generalist). */
export function CreatePanel({ workforce, library, onClose, initialTab = 'chief' }: Props) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [result, setResult] = useState<CreateResult | null>(null);

  const done = (r: CreateResult) => setResult(r);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Create">
        <header>
          <nav className="tabs">
            {(['chief', 'specialist', 'variant', 'project'] as Tab[]).map((t) => (
              <button key={t} className={t === tab ? 'active' : ''} onClick={() => { setTab(t); setResult(null); }}>
                {t === 'chief' ? '🗂️ Ask Chief of Staff' : t === 'specialist' ? 'Specialist' : t === 'variant' ? 'Variant' : 'Project'}
              </button>
            ))}
          </nav>
          <button className="ghost" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="modal-body">
          {tab === 'chief' && <ChiefOfStaff mine={workforce.specialists} library={library} />}
          {tab === 'specialist' && <SpecialistForm workforce={workforce} onDone={done} />}
          {tab === 'variant' && <VariantForm workforce={workforce} onDone={done} />}
          {tab === 'project' && <ProjectForm workforce={workforce} onDone={done} />}
          {result && (
            <div className={`result ${result.ok ? 'ok' : 'err'}`}>
              {result.ok ? `Saved ${result.file} — the map reloads automatically.` : result.error}
              {!result.ok && result.yaml && <pre>{result.yaml}</pre>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

function SpecialistForm({ workforce, onDone }: { workforce: Workforce; onDone: (r: CreateResult) => void }) {
  const [f, setF] = useState({ name: '', role: '', emoji: '🤖', color: '#7c8cff', description: '', skills: '', voice: '', instructions: '' });
  const [subteam, setSubteam] = useState<string[]>([]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        onDone(await api.createSpecialist({ id: slug(f.name), ...f, skills: csv(f.skills), subteam }));
      }}
    >
      <p className="muted">A reusable, skill-based agent. Clone it into any project; what it learns is shared by every clone.</p>
      <div className="row">
        <Field label="Name"><input required value={f.name} onChange={set('name')} placeholder="Message Drafter" /></Field>
        <Field label="Emoji"><input value={f.emoji} onChange={set('emoji')} className="short" /></Field>
        <Field label="Colour"><input type="color" value={f.color} onChange={set('color')} className="short" /></Field>
      </div>
      <Field label="Role"><input required value={f.role} onChange={set('role')} placeholder="Writes messages and emails" /></Field>
      <Field label="Skills" hint="Comma-separated"><input value={f.skills} onChange={set('skills')} placeholder="drafting, summarising, tone-matching" /></Field>
      <Field label="Default voice"><input value={f.voice} onChange={set('voice')} placeholder="Clear and concise" /></Field>
      <Field label="Instructions"><textarea rows={4} value={f.instructions} onChange={set('instructions')} placeholder="How this specialist works (mechanics shared by every variant)…" /></Field>
      {workforce.specialists.size > 0 && (
        <Field label="Sub-team" hint="Specialists this one leads">
          <div className="checks">
            {[...workforce.specialists.values()].map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={subteam.includes(s.id)}
                  onChange={(e) => setSubteam(e.target.checked ? [...subteam, s.id] : subteam.filter((x) => x !== s.id))}
                />
                {s.emoji} {s.name}
              </label>
            ))}
          </div>
        </Field>
      )}
      <button type="submit" className="primary">Create specialist</button>
    </form>
  );
}

function VariantForm({ workforce, onDone }: { workforce: Workforce; onDone: (r: CreateResult) => void }) {
  const specs = [...workforce.specialists.values()];
  const [base, setBase] = useState(specs[0]?.id ?? '');
  const [f, setF] = useState({ id: '', name: '', emoji: '', voice: '', instructions: '', skills: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const tpl = workforce.specialists.get(base);
  if (!specs.length) return <p className="muted">Create a specialist first.</p>;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        onDone(
          await api.addVariant(base, {
            id: slug(f.id),
            name: f.name || undefined,
            emoji: f.emoji || undefined,
            voice: f.voice,
            instructions: f.instructions,
            skills: csv(f.skills),
          }),
        );
      }}
    >
      <p className="muted">
        Same mechanics, different voice or context. Example: <code>drafter</code> with <code>personal</code> and <code>work</code> variants.
        Mechanics learnings stay shared; voice learnings stay with the variant.
      </p>
      <Field label="Base specialist">
        <select value={base} onChange={(e) => setBase(e.target.value)}>
          {specs.map((s) => <option key={s.id} value={s.id}>{s.emoji} {s.name}</option>)}
        </select>
      </Field>
      {tpl && tpl.variants.length > 0 && (
        <p className="muted">Existing variants: {tpl.variants.map((v) => v.id).join(', ')}</p>
      )}
      <div className="row">
        <Field label="Variant id"><input required value={f.id} onChange={set('id')} placeholder="personal" /></Field>
        <Field label="Display name"><input value={f.name} onChange={set('name')} placeholder="Personal Drafter" /></Field>
        <Field label="Emoji"><input value={f.emoji} onChange={set('emoji')} className="short" placeholder={tpl?.emoji} /></Field>
      </div>
      <Field label="Voice"><input value={f.voice} onChange={set('voice')} placeholder="Warm, casual, first names, light humour" /></Field>
      <Field label="Extra instructions" hint="Appended to the base specialist's instructions"><textarea rows={3} value={f.instructions} onChange={set('instructions')} /></Field>
      <Field label="Extra skills" hint="Comma-separated, optional"><input value={f.skills} onChange={set('skills')} /></Field>
      <button type="submit" className="primary">Add variant</button>
    </form>
  );
}

interface TeamPick {
  template: string;
  variant: string;
}

function ProjectForm({ workforce, onDone }: { workforce: Workforce; onDone: (r: CreateResult) => void }) {
  const specs = [...workforce.specialists.values()];
  const [f, setF] = useState({ name: '', summary: '', spec: '', color: '#3dd6a3', gName: '', gEmoji: '🧭', goals: '', knowledge: '' });
  const [team, setTeam] = useState<TeamPick[]>([]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const members = team.map((t) => ({
          template: t.template,
          variant: t.variant || undefined,
          as: t.variant ? `${t.template}-${t.variant}` : t.template,
        }));
        onDone(
          await api.createProject({
            id: slug(f.name),
            name: f.name,
            summary: f.summary,
            spec: f.spec,
            color: f.color,
            generalist: { name: f.gName || `${f.name} Lead`, emoji: f.gEmoji, goals: lines(f.goals), knowledge: lines(f.knowledge) },
            team: members,
            // Sensible starting wiring: the generalist sets priorities, members report back.
            channels: members.flatMap((m) => [
              { from: 'generalist', to: m.as, carries: 'priorities' },
              { from: m.as, to: 'generalist', carries: 'reports' },
            ]),
          }),
        );
      }}
    >
      <p className="muted">A project gets one generalist who owns its domain knowledge and spec, plus clones of your specialists.</p>
      <div className="row">
        <Field label="Project name"><input required value={f.name} onChange={set('name')} placeholder="Harbor Bridge" /></Field>
        <Field label="Colour"><input type="color" value={f.color} onChange={set('color')} className="short" /></Field>
      </div>
      <Field label="Summary"><input value={f.summary} onChange={set('summary')} /></Field>
      <Field label="Specification" hint="Markdown: scope, constraints, requirements. The generalist owns this.">
        <textarea rows={5} value={f.spec} onChange={set('spec')} />
      </Field>
      <div className="row">
        <Field label="Generalist name"><input value={f.gName} onChange={set('gName')} placeholder={f.name ? `${f.name} Lead` : 'Project Lead'} /></Field>
        <Field label="Emoji"><input value={f.gEmoji} onChange={set('gEmoji')} className="short" /></Field>
      </div>
      <Field label="Goals" hint="One per line"><textarea rows={3} value={f.goals} onChange={set('goals')} /></Field>
      <Field label="Knowledge sources" hint="Paths or URLs, one per line"><textarea rows={2} value={f.knowledge} onChange={set('knowledge')} /></Field>
      <Field label="Team (clones of specialists)">
        <div className="team-picker">
          {team.map((t, i) => {
            const tpl = workforce.specialists.get(t.template);
            return (
              <div key={i} className="row">
                <select value={t.template} onChange={(e) => setTeam(team.map((x, j) => (j === i ? { template: e.target.value, variant: '' } : x)))}>
                  {specs.map((s) => <option key={s.id} value={s.id}>{s.emoji} {s.name}</option>)}
                </select>
                <select value={t.variant} onChange={(e) => setTeam(team.map((x, j) => (j === i ? { ...x, variant: e.target.value } : x)))}>
                  <option value="">base</option>
                  {tpl?.variants.map((v) => <option key={v.id} value={v.id}>{v.id}</option>)}
                </select>
                <button type="button" className="ghost" onClick={() => setTeam(team.filter((_, j) => j !== i))}>✕</button>
              </div>
            );
          })}
          {specs.length > 0 && (
            <button type="button" className="ghost" onClick={() => setTeam([...team, { template: specs[0].id, variant: '' }])}>
              ＋ Add specialist
            </button>
          )}
        </div>
      </Field>
      <button type="submit" className="primary">Create project</button>
    </form>
  );
}
