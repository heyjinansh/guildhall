/**
 * An agent's process, the way Claude Code shows it: thinking, what it says
 * along the way, each tool it uses (inputs, then result). Live while it
 * works; folded into "Show process" under each finished reply.
 */
import { useEffect, useRef, useState } from 'react';
import type { Step } from '../../runtime/types';
import { Markdown } from '../Markdown';

export function Process({ steps, live = false }: { steps: Step[]; live?: boolean }) {
  return (
    <ol className={`process ${live ? 'live' : ''}`}>
      {steps.map((s, i) => (
        <StepRow key={s.id} s={s} active={live && i === steps.length - 1} />
      ))}
    </ol>
  );
}

function StepRow({ s, active }: { s: Step; active: boolean }) {
  const [open, setOpen] = useState(false);
  const tail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active && s.kind === 'thinking' && tail.current) tail.current.scrollTop = tail.current.scrollHeight;
  }, [active, s.text, s.kind]);

  if (s.kind === 'thinking') {
    return (
      <li className="step thinking">
        <div className="step-head">
          <span className="step-icon">{active ? <span className="spin" /> : '✻'}</span>
          <span>{active ? 'Thinking…' : 'Thought'}</span>
        </div>
        <div className="step-thinking" ref={tail}>{s.text}</div>
      </li>
    );
  }
  if (s.kind === 'text') {
    return (
      <li className="step text">
        <span className="step-icon">⏺</span>
        <Markdown text={s.text} />
      </li>
    );
  }
  const running = !s.done && s.result === undefined;
  return (
    <li className={`step tool ${s.error ? 'error' : ''}`}>
      <button className="step-head linkish" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="step-icon">{running ? <span className="spin" /> : s.error ? '✗' : '⏺'}</span>
        <strong>{s.title}</strong>
        {s.text && <span className="step-args">{s.text.split('\n')[0].slice(0, 90)}</span>}
        <span className="muted small">{running ? 'running…' : open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="step-detail">
          {s.text && <pre>{s.text}</pre>}
          {s.result !== undefined && (
            <>
              <div className="muted small">{s.error ? 'Error' : 'Result'}</div>
              <pre>{s.result || '(empty)'}</pre>
            </>
          )}
        </div>
      )}
      {!open && s.result !== undefined && <div className="step-result">⎿ {s.result.split('\n')[0].slice(0, 120) || '(empty)'}</div>}
    </li>
  );
}

/** "Show process · 4 steps (hire_employee, add_to_team)" under a finished reply. */
export function ProcessSummary({ steps }: { steps: Step[] }) {
  const tools = [...new Set(steps.filter((s) => s.kind === 'tool').map((s) => s.title))];
  const thought = steps.some((s) => s.kind === 'thinking');
  return (
    <details className="process-summary">
      <summary>
        {thought ? 'Thought' : 'Worked'}
        {tools.length ? ` · used ${tools.slice(0, 4).join(', ')}${tools.length > 4 ? '…' : ''}` : ''}
        <span className="muted"> · show process</span>
      </summary>
      <Process steps={steps} />
    </details>
  );
}
