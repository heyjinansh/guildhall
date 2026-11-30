/**
 * Asking before Guildhall touches this Mac's Mail, Calendar or Contacts.
 *
 * - <MacAppsPrompt>: shown when the app opens, only for apps you haven't
 *   answered yet. A "No" is saved and never asked again.
 * - <MacAppsSettings>: in Connections, to change your answers later.
 *
 * Saying "Allow" here then lets macOS show its own permission prompt for that app.
 */
import { useEffect, useState } from 'react';

export const MAC_APPS = ['Mail', 'Calendar', 'Contacts'] as const;
type MacApp = (typeof MAC_APPS)[number];
type Choice = 'yes' | 'no';
type Choices = Partial<Record<MacApp, Choice>>;

const WHAT: Record<MacApp, string> = {
  Mail: 'so agents you choose can read (and, with your approval, send) mail from accounts in Mail',
  Calendar: 'so agents you choose can see and add events in Calendar',
  Contacts: 'so agents you choose can look people up in Contacts',
};

async function load(): Promise<{ mac: boolean; apps: Choices }> {
  const res = await fetch('/api/connections/mac/apps');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function save(patch: Partial<Record<MacApp, Choice | null>>): Promise<Choices> {
  const res = await fetch('/api/connections/mac/apps', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j.apps;
}

/** After an "Allow", touch the apps once so macOS asks its own question now, not mid-task. */
const askMacOS = () => fetch('/api/connections/mac/discover').catch(() => undefined);

export function MacAppsPrompt() {
  const [pending, setPending] = useState<MacApp[] | null>(null);
  const [answers, setAnswers] = useState<Partial<Record<MacApp, Choice>>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    load()
      .then((r) => setPending(r.mac ? MAC_APPS.filter((a) => !r.apps[a]) : []))
      .catch(() => setPending([]));
  }, []);

  if (!pending?.length) return null;
  const done = pending.every((a) => answers[a]);

  const finish = async () => {
    try {
      const apps = await save(answers);
      setPending([]);
      if (MAC_APPS.some((a) => apps[a] === 'yes' && answers[a] === 'yes')) void askMacOS();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Mac apps">
        <header>
          <strong>🍎 Use this Mac’s apps?</strong>
        </header>
        <div className="modal-body">
          <p className="muted small">
            Guildhall can work through the accounts already in this Mac’s apps, with no passwords to paste. Nothing is shared
            with an agent until you make a view for it in Connections. If you say no, Guildhall won’t touch that app or ask again.
            You can change this any time in 🔌 Connections → Mac apps.
          </p>
          {pending.map((app) => (
            <div key={app} className="mac-app-row">
              <div>
                <strong>{app}</strong>
                <div className="small muted">{WHAT[app]}</div>
              </div>
              <div className="seg">
                <button className={answers[app] === 'yes' ? 'active' : ''} onClick={() => setAnswers((x) => ({ ...x, [app]: 'yes' }))}>
                  Allow
                </button>
                <button className={answers[app] === 'no' ? 'active' : ''} onClick={() => setAnswers((x) => ({ ...x, [app]: 'no' }))}>
                  No
                </button>
              </div>
            </div>
          ))}
          {error && <div className="result err">{error}</div>}
          <p className="small muted">For each app you allow, macOS will then ask once whether Terminal may control it. Click OK.</p>
          <div className="row-end">
            <button className="primary" disabled={!done} onClick={finish}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function MacAppsSettings({ onChange }: { onChange?: () => void }) {
  const [state, setState] = useState<{ mac: boolean; apps: Choices } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    load().then(setState).catch((e) => setError((e as Error).message));
  }, []);
  if (!state?.mac) return null;

  const set = async (app: MacApp, v: Choice) => {
    try {
      const apps = await save({ [app]: v });
      setState({ mac: true, apps });
      if (v === 'yes') void askMacOS();
      onChange?.();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="conn-setup">
      <h3>Mac apps</h3>
      <p className="small muted">Which of this Mac’s apps Guildhall may use. Turned-off apps are never touched.</p>
      {MAC_APPS.map((app) => (
        <label key={app} className="mac-app-toggle">
          <input type="checkbox" checked={state.apps[app] === 'yes'} onChange={(e) => set(app, e.target.checked ? 'yes' : 'no')} /> {app}
          {!state.apps[app] && <span className="small muted"> (not asked yet)</span>}
        </label>
      ))}
      {error && <div className="result err">{error}</div>}
    </div>
  );
}
