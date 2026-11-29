/**
 * Shows which AI tools are installed and lets the user set their preference
 * order. Used in the "AI tools" panel and in first-run setup.
 */
import { useEffect, useState } from 'react';
import { fetchProviders, ProviderRow, savePrefs } from '../core/conductorClient';
import type { ProviderId, ProviderPrefs } from '../core/providers';

interface Props {
  /** Called after a successful save. */
  onSaved?: (prefs: ProviderPrefs) => void;
  saveLabel?: string;
}

export function ProvidersEditor({ onSaved, saveLabel = 'Save' }: Props) {
  const [rows, setRows] = useState<ProviderRow[] | null>(null);
  const [prefs, setPrefs] = useState<ProviderPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    fetchProviders()
      .then((d) => {
        setRows(d.providers);
        setPrefs(d.prefs);
        setError(null);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  if (error) {
    return (
      <div className="result err">
        Couldn’t reach the local conductor ({error}). AI tools can only be managed when Guildhall runs with
        <code>npm run dev</code> on your computer.
      </div>
    );
  }
  if (!rows || !prefs) return <p className="muted">Checking which AI tools are installed…</p>;

  const byId = new Map(rows.map((r) => [r.id, r]));
  const move = (i: number, d: -1 | 1) => {
    const order = [...prefs.order];
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    setPrefs({ ...prefs, order });
    setSaved(false);
  };
  const toggle = (id: ProviderId) => {
    const disabled = prefs.disabled.includes(id) ? prefs.disabled.filter((x) => x !== id) : [...prefs.disabled, id];
    setPrefs({ ...prefs, disabled });
    setSaved(false);
  };
  const ready = prefs.order.filter((id) => byId.get(id)?.installed && !prefs.disabled.includes(id));

  return (
    <div className="providers">
      <p className="muted">
        Guildhall uses the official AI tools you’ve installed and signed into. It never sees your passwords. Work goes
        to the first available tool in this order; when one runs out of usage, the next takes over.
      </p>
      <ol className="provider-list">
        {prefs.order.map((id, i) => {
          const r = byId.get(id)!;
          const off = prefs.disabled.includes(id);
          return (
            <li key={id} className={`provider ${r.installed ? 'installed' : 'missing'} ${off ? 'off' : ''}`}>
              <div className="provider-rank">{i + 1}</div>
              <div className="provider-main">
                <div className="provider-name">
                  {r.name} <span className="muted">· {r.plan}</span>
                </div>
                {r.installed ? (
                  <div className="provider-state ok">✓ Installed {r.version && <span className="muted">({r.version})</span>}</div>
                ) : (
                  <div className="provider-state">
                    Not installed. Install: <code>{r.install}</code>
                  </div>
                )}
                {r.installed && <div className="muted small">{r.signIn} if you haven’t already.</div>}
              </div>
              <div className="provider-controls">
                <label className="switch" title={off ? 'Disabled' : 'Enabled'}>
                  <input type="checkbox" checked={!off} onChange={() => toggle(id)} aria-label={`Use ${r.name}`} />
                  Use
                </label>
                <button className="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${r.name} up`}>↑</button>
                <button className="ghost" onClick={() => move(i, 1)} disabled={i === prefs.order.length - 1} aria-label={`Move ${r.name} down`}>↓</button>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="providers-footer">
        <span className={ready.length ? 'muted' : 'warn'}>
          {ready.length
            ? `${ready.length} tool${ready.length > 1 ? 's' : ''} ready. First choice: ${byId.get(ready[0])!.name}.`
            : 'No tools ready yet. Install at least one, then re-check.'}
        </span>
        <span className="row-gap">
          <button className="ghost" onClick={load} disabled={loading}>{loading ? 'Checking…' : '↻ Re-check'}</button>
          <button
            className="primary-sm"
            onClick={async () => {
              try {
                const p = await savePrefs(prefs);
                setPrefs(p);
                setSaved(true);
                onSaved?.(p);
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            {saved ? '✓ Saved' : saveLabel}
          </button>
        </span>
      </div>
    </div>
  );
}
