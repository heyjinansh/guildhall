/**
 * Connections: your outside accounts (Gmail and Yahoo / IMAP inboxes, Google Drives, Telegram bots, your own
 * MCP plugins) and exactly which agents may use each one.
 */
import { MacAppsSettings } from './MacApps';
import { useEffect, useMemo, useState } from 'react';
import { Connection, ConnectionKind, IMAP_PRESETS, IMAP_PROVIDERS, ImapProvider, KIND_LABELS, MailServer, WritePolicy } from '../core/connections';
import { slug } from '../core/starter';
import type { Workforce } from '../core/workforce';

interface Summary {
  id: string;
  name: string;
  kind: ConnectionKind;
  access: string[];
  permissions: { write: WritePolicy };
  account?: string;
  email?: string;
  inbox?: string;
  allowFrom?: number[];
  status: { ok: boolean; message: string; needsSignIn?: boolean };
  secrets: Record<string, boolean>;
  [k: string]: unknown;
}

interface Data {
  connections: Summary[];
  errors: string[];
  google: { configured: boolean };
  secretsIn: string;
}

const isGoogle = (k?: ConnectionKind) => k === 'gmail' || k === 'gdrive';

const WRITE_LABELS: Record<WritePolicy, string> = {
  off: 'Read only',
  ask: 'Ask me before sending or changing anything',
  allow: 'Allowed to send and change things',
};

function macScope(c: Summary) {
  const mail = (c.mail as { accounts?: string[] })?.accounts ?? [];
  const cals = (c.calendars as string[]) ?? [];
  const ct = (c.contacts as { groups?: string[]; all?: boolean }) ?? {};
  return [
    mail.length ? `Mail: ${mail.join(', ')}` : '',
    cals.length ? `Calendars: ${cals.join(', ')}` : '',
    ct.all ? 'All contacts' : ct.groups?.length ? `Contacts: ${ct.groups.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j as T;
}

export function ConnectionsPanel({ workforce, onClose }: { workforce: Workforce; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<Summary> | null>(null);
  const [showGoogle, setShowGoogle] = useState(false);
  const [tests, setTests] = useState<Record<string, string>>({});

  const load = () =>
    api<Data>('/api/connections/')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
    // Google sign-in happens in another tab; refresh when it reports back or when this tab regains focus.
    const onMsg = (e: MessageEvent) => e.data === 'guildhall-signed-in' && load();
    window.addEventListener('message', onMsg);
    window.addEventListener('focus', load);
    return () => {
      window.removeEventListener('message', onMsg);
      window.removeEventListener('focus', load);
    };
  }, []);

  const agents = useMemo(
    () => workforce.projects.map((p) => ({ id: p.def.id, name: p.def.name, agents: p.agents.map((a) => ({ id: a.id, name: a.name })) })),
    [workforce],
  );

  const test = async (id: string) => {
    setTests((t) => ({ ...t, [id]: 'Testing…' }));
    try {
      const r = await api<{ ok: boolean; message: string; tools: string[] }>(`/api/connections/${id}/test`, { method: 'POST' });
      setTests((t) => ({ ...t, [id]: `${r.ok ? '✓' : '✗'} ${r.message}${r.tools.length ? `\nTools: ${r.tools.join(', ')}` : ''}` }));
    } catch (e) {
      setTests((t) => ({ ...t, [id]: `✗ ${(e as Error).message}` }));
    }
    load();
  };

  const remove = async (c: Summary) => {
    if (!confirm(`Remove ${c.name}? Its saved credentials are deleted too. Agents lose access immediately.`)) return;
    await api(`/api/connections/${c.id}`, { method: 'DELETE' }).catch((e) => setError(e.message));
    load();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Connections">
        <header>
          <strong>🔌 Connections</strong>
          <button className="ghost" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="modal-body">
          <p className="muted">
            Accounts your agents can use. Each one lists exactly which agents have access. Agents never see passwords or
            tokens: Guildhall keeps them ({data?.secretsIn ?? '…'}) and makes every call for them.
          </p>
          {error && <div className="result err">{error}</div>}
          <MacAppsSettings />
          {data?.errors.length ? <div className="result err">{data.errors.join('\n')}</div> : null}

          {editing ? (
            <ConnectionForm
              initial={editing}
              agents={agents}
              existing={data?.connections ?? []}
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                load();
              }}
            />
          ) : (
            <>
              <ul className="conn-list">
                {data?.connections.map((c) => (
                  <li key={c.id} className="conn">
                    <div className="conn-head">
                      <span className="conn-emoji">{KIND_LABELS[c.kind].emoji}</span>
                      <div className="conn-title">
                        <strong>{c.name}</strong> <span className="muted small">· {KIND_LABELS[c.kind].label}{c.account || c.email ? ` · ${c.account ?? c.email}` : ''}</span>
                        <div className={`small ${c.status.ok ? 'ok' : 'warn'}`}>{c.status.message}</div>
                      </div>
                      <div className="row-gap">
                        {isGoogle(c.kind) && (
                          <button
                            className={c.status.needsSignIn ? 'primary-sm' : ''}
                            disabled={!data.google.configured}
                            title={data.google.configured ? '' : 'Set up Google sign-in first'}
                            onClick={() => window.open(`/api/connections/${c.id}/signin`, '_blank', 'noopener=no')}
                          >
                            {c.account ? 'Sign in again' : 'Sign in with Google'}
                          </button>
                        )}
                        <button onClick={() => test(c.id)}>Test</button>
                        <button onClick={() => setEditing(c)}>Edit</button>
                        <button onClick={() => remove(c)}>Remove</button>
                      </div>
                    </div>
                    <div className="small conn-meta">
                      <span>
                        Access:{' '}
                        {c.access.length ? c.access.map((a) => <code key={a}>{a}</code>) : <span className="warn">no agents yet</span>}
                      </span>
                      <span>· {WRITE_LABELS[c.permissions.write]}</span>
                      {c.kind === 'telegram' && <span>· Inbox: {c.inbox ? <code>{c.inbox}</code> : 'none'}</span>}
                      {c.kind === 'mac' && <span>· {macScope(c)}</span>}
                    </div>
                    {tests[c.id] && <div className="result small">{tests[c.id]}</div>}
                  </li>
                ))}
              </ul>
              {data && !data.connections.length && <p>No connections yet. Add your first inbox or bot below.</p>}
              <div className="row-gap" style={{ marginTop: 12 }}>
                <button onClick={() => setEditing({ kind: 'gmail' })} title="Gmail through Google sign-in (needs the one-time Google setup)">＋ Gmail (Google sign-in)</button>
                <button onClick={() => setEditing({ kind: 'gdrive' })}>＋ Google Drive</button>
                <button className="primary-sm" onClick={() => setEditing({ kind: 'imap' })} title="Gmail, Yahoo, iCloud, Outlook… with an app password: no developer setup">＋ Email (app password)</button>
                <button onClick={() => setEditing({ kind: 'mac' })} title="The accounts already in this Mac's Mail, Calendar and Contacts apps: no passwords to enter">＋ Mac Mail &amp; Calendar view</button>
                <button onClick={() => setEditing({ kind: 'telegram' })}>＋ Telegram bot</button>
                <button onClick={() => setEditing({ kind: 'mcp' })}>＋ Plugin (MCP server)</button>
                <span className="spacer" />
                <button className="ghost" onClick={() => setShowGoogle((s) => !s)}>
                  Google sign-in {data?.google.configured ? '✓' : '(not set up)'}
                </button>
              </div>
              {(showGoogle || (data && !data.google.configured && data.connections.some((c) => isGoogle(c.kind)))) && (
                <GoogleSetup configured={!!data?.google.configured} onSaved={load} />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function GoogleSetup({ configured, onSaved }: { configured: boolean; onSaved: () => void }) {
  const [json, setJson] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    try {
      await api('/api/connections/google-client', { method: 'PUT', body: JSON.stringify({ json }) });
      setMsg({ ok: true, text: 'Saved. Now press “Sign in with Google” on each Gmail and Drive connection.' });
      setJson('');
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  return (
    <div className="conn-setup">
      <h3>Google sign-in {configured && <span className="ok small">✓ set up</span>}</h3>
      <p className="small muted">
        One-time, about 5 minutes. Google requires your own sign-in app so your mail and files go straight from Google to your Mac.
      </p>
      <ol className="small">
        <li>
          Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a> and create a project (any name, e.g. “Guildhall”).
        </li>
        <li>
          Enable the APIs you’ll use: <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a> for inboxes,{' '}
          <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">Google Drive API</a> for Drive.
        </li>
        <li>
          <a href="https://console.cloud.google.com/auth/branding" target="_blank" rel="noreferrer">Set up the consent screen</a>: External, your own email as support and
          developer contact. Under <em>Audience</em>, add each Google address you’ll connect as a test user, then press <strong>Publish app</strong> (otherwise Google signs you out
          every 7 days; you’ll see an “unverified app” warning when signing in, which is expected for your own app).
        </li>
        <li>
          <a href="https://console.cloud.google.com/auth/clients/create" target="_blank" rel="noreferrer">Create an OAuth client</a> of type <strong>Desktop app</strong>, download its JSON and paste it here.
        </li>
      </ol>
      <label className="field">
        <span>OAuth client JSON</span>
        <textarea rows={4} value={json} onChange={(e) => setJson(e.target.value)} placeholder='{"installed":{"client_id":"…","client_secret":"…"}}' />
      </label>
      <div className="row-gap" style={{ marginTop: 8 }}>
        <button className="primary-sm" disabled={!json.trim()} onClick={save}>Save</button>
      </div>
      {msg && <div className={`result ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}
    </div>
  );
}

const PROVIDER_LABELS: Record<ImapProvider, string> = {
  gmail: IMAP_PRESETS.gmail.label,
  yahoo: IMAP_PRESETS.yahoo.label,
  icloud: IMAP_PRESETS.icloud.label,
  outlook: IMAP_PRESETS.outlook.label,
  custom: 'Other (Fastmail, your own domain…)',
};

const serverText = (s?: MailServer) => (s ? `${s.host}:${s.port}` : '');
function parseServer(text: string, label: string): MailServer | string {
  const m = text.trim().match(/^([a-z0-9.-]+):(\d{1,5})$/i);
  return m ? { host: m[1], port: Number(m[2]) } : `${label} server should look like imap.example.com:993`;
}

interface Discovery {
  mail: { accounts: { name: string; emails: string[]; enabled: boolean }[]; error?: string };
  calendars: { calendars: { name: string; writable: boolean }[]; error?: string };
  contacts: { groups: string[]; error?: string };
}

/** Tick boxes for what this Mac has, plus anything already in the view that the Mac no longer reports. */
function Checklist({
  title,
  items,
  chosen,
  onChange,
  error,
  loading,
  empty,
}: {
  title: string;
  items: { name: string; note?: string }[];
  chosen: string[];
  onChange: (v: string[]) => void;
  error?: string;
  loading: boolean;
  empty: string;
}) {
  const all = [...items, ...chosen.filter((c) => !items.some((i) => i.name === c)).map((name) => ({ name, note: loading ? '' : 'not found on this Mac' }))];
  const flip = (n: string) => onChange(chosen.includes(n) ? chosen.filter((x) => x !== n) : [...chosen, n]);
  return (
    <div className="field">
      <span>{title}</span>
      {loading && <small>Asking this Mac…</small>}
      {error && <div className="result err small">{error}</div>}
      {!loading && !error && !all.length && <small>{empty}</small>}
      {all.map((i) => (
        <label key={i.name} className="check">
          <input type="checkbox" checked={chosen.includes(i.name)} onChange={() => flip(i.name)} /> {i.name} {i.note && <span className="muted small">{i.note}</span>}
        </label>
      ))}
    </div>
  );
}

interface EnvRow {
  key: string;
  value: string;
  secret: boolean;
}

function ConnectionForm({
  initial,
  agents,
  existing,
  onCancel,
  onSaved,
}: {
  initial: Partial<Summary>;
  agents: { id: string; name: string; agents: { id: string; name: string }[] }[];
  existing: Summary[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const kind = initial.kind as ConnectionKind;
  const isNew = !initial.id;
  const [name, setName] = useState(initial.name ?? '');
  const [id, setId] = useState(initial.id ?? '');
  const [access, setAccess] = useState<string[]>(initial.access ?? []);
  const [write, setWrite] = useState<WritePolicy>(initial.permissions?.write ?? (kind === 'telegram' ? 'allow' : 'ask'));
  const [botToken, setBotToken] = useState('');
  const [inbox, setInbox] = useState((initial.inbox as string) ?? '');
  const [notifyApprovals, setNotify] = useState((initial.notifyApprovals as boolean) ?? true);
  const [command, setCommand] = useState((initial.command as string) ?? '');
  const [args, setArgs] = useState(((initial.args as string[]) ?? []).join('\n'));
  const [readTools, setReadTools] = useState(((initial.readTools as string[]) ?? []).join(', '));
  const [env, setEnv] = useState<EnvRow[]>(
    Object.entries((initial.env as Record<string, string>) ?? {}).map(([key, v]) => ({ key, value: v.startsWith('secret:') ? '' : v, secret: v.startsWith('secret:') })),
  );
  const [provider, setProvider] = useState<ImapProvider>((initial.provider as ImapProvider) ?? 'gmail');
  const [email, setEmail] = useState((initial.email as string) ?? '');
  const [appPassword, setAppPassword] = useState('');
  const [imapServer, setImapServer] = useState(serverText(initial.imap as MailServer | undefined));
  const [smtpServer, setSmtpServer] = useState(serverText(initial.smtp as MailServer | undefined));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [mailAccounts, setMailAccounts] = useState<string[]>((initial.mail as { accounts?: string[] })?.accounts ?? []);
  const [calendars, setCalendars] = useState<string[]>((initial.calendars as string[]) ?? []);
  const [groups, setGroups] = useState<string[]>((initial.contacts as { groups?: string[] })?.groups ?? []);
  const [allContacts, setAllContacts] = useState<boolean>((initial.contacts as { all?: boolean })?.all ?? false);
  const [found, setFound] = useState<Discovery | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const discover = () => {
    setDiscovering(true);
    api<Discovery>('/api/connections/mac/discover')
      .then(setFound)
      .catch((e) => setError(e.message))
      .finally(() => setDiscovering(false));
  };
  useEffect(() => {
    if (kind === 'mac') discover();
  }, [kind]);

  const effectiveId = isNew ? id || slug(name) : initial.id!;
  const toggle = (key: string) => setAccess((a) => (a.includes(key) ? a.filter((x) => x !== key) : [...a, key]));

  const save = async () => {
    setError(null);
    if (isNew && existing.some((c) => c.id === effectiveId)) return setError(`A connection with id ${effectiveId} already exists.`);
    const base = { id: effectiveId, name: name.trim() || effectiveId, kind, access, permissions: { write } };
    let connection: Partial<Connection> & Record<string, unknown> = base;
    const secrets: Record<string, string> = {};
    if (kind === 'telegram') {
      connection = { ...base, inbox: inbox || undefined, notifyApprovals };
      if (botToken.trim()) secrets['bot-token'] = botToken.trim();
      else if (isNew) return setError('Paste the bot token from @BotFather.');
    }
    if (kind === 'imap') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter the mailbox’s email address.');
      const servers: Record<string, MailServer> = {};
      if (provider === 'custom') {
        const imap = parseServer(imapServer, 'IMAP');
        const smtp = parseServer(smtpServer, 'SMTP');
        if (typeof imap === 'string') return setError(imap);
        if (typeof smtp === 'string') return setError(smtp);
        Object.assign(servers, { imap, smtp });
      }
      connection = { ...base, provider, email: email.trim(), ...servers };
      // App passwords are often shown in groups ("abcd efgh …"); the spaces aren't part of them.
      const pw = appPassword.replace(/\s+/g, '');
      if (pw) secrets['app-password'] = pw;
      else if (!initial.secrets?.['app-password']) return setError('Paste an app password for this mailbox.');
    }
    if (kind === 'mac') {
      if (!mailAccounts.length && !calendars.length && !groups.length && !allContacts) return setError('Tick at least one mail account, calendar or contact group.');
      connection = { ...base, mail: { accounts: mailAccounts }, calendars, contacts: { groups: allContacts ? [] : groups, all: allContacts } };
    }
    if (kind === 'mcp') {
      if (!command.trim()) return setError('Command is required, e.g. npx or node.');
      const envOut: Record<string, string> = {};
      for (const r of env.filter((r) => r.key.trim())) {
        if (r.secret) {
          envOut[r.key] = `secret:${r.key}`;
          if (r.value) secrets[r.key] = r.value;
        } else envOut[r.key] = r.value;
      }
      connection = {
        ...base,
        command: command.trim(),
        args: args.split('\n').map((a) => a.trim()).filter(Boolean),
        env: envOut,
        readTools: readTools.split(',').map((t) => t.trim()).filter(Boolean),
      };
    }
    setSaving(true);
    try {
      await api('/api/connections/', { method: 'POST', body: JSON.stringify({ connection, secrets }) });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="conn-form">
      <h3>
        {KIND_LABELS[kind].emoji} {isNew ? 'New' : 'Edit'} {KIND_LABELS[kind].label}
      </h3>
      <div className="row">
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'gmail' ? 'Personal Gmail' : kind === 'gdrive' ? 'Personal Drive' : kind === 'imap' ? 'Personal Gmail' : kind === 'telegram' ? 'My phone' : kind === 'mac' ? 'Work view' : 'Drive plugin'} />
        </label>
        <label className="field">
          <span>Id {isNew ? '' : '(fixed)'}</span>
          <input value={effectiveId} disabled={!isNew} onChange={(e) => setId(slug(e.target.value))} />
        </label>
      </div>

      {kind === 'gmail' && <p className="small muted">After saving, press “Sign in with Google” and pick the account. Add one Gmail connection per inbox.</p>}
      {kind === 'gdrive' && (
        <p className="small muted">
          After saving, press “Sign in with Google” and pick the account. Add one Drive connection per Google account. Agents can search and read
          everything in it; if you allow writing, they can only create new Docs, never change or delete your existing files.
        </p>
      )}

      {kind === 'imap' && (
        <>
          <div className="row">
            <label className="field">
              <span>Provider</span>
              <select value={provider} onChange={(e) => setProvider(e.target.value as ImapProvider)}>
                {IMAP_PROVIDERS.map((p) => (
                  <option key={p} value={p}>{PROVIDER_LABELS[p]}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Email address</span>
              <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={provider === 'gmail' ? 'you@gmail.com' : 'you@yahoo.com'} />
            </label>
          </div>
          {provider === 'gmail' && (
            <ol className="small muted">
              <li>
                Make sure <strong>2-Step Verification</strong> is on for this Google account (<a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noreferrer">check here</a>); Google only offers app passwords with it on.
              </li>
              <li>
                Open <a href={IMAP_PRESETS.gmail.appPasswordUrl} target="_blank" rel="noreferrer">Google App passwords</a> (signed in as this account), name it “Guildhall”, and paste the 16-letter password here. Your normal password won’t work.
              </li>
              <li>No Google Cloud setup needed. You can remove the app password any time on that page to cut off access.</li>
            </ol>
          )}
          {provider === 'yahoo' && (
            <ol className="small muted">
              <li>
                Open <a href={IMAP_PRESETS.yahoo.appPasswordUrl} target="_blank" rel="noreferrer">Yahoo Account security</a> (sign in as this mailbox).
              </li>
              <li>Turn on <strong>2-step verification</strong> if it isn’t already; Yahoo only offers app passwords with it on.</li>
              <li>
                Choose <strong>Generate app password</strong> (under <em>How you sign in</em>), name it “Guildhall”, and paste the password here. Your normal Yahoo password won’t work.
              </li>
            </ol>
          )}
          {provider === 'icloud' && (
            <p className="small muted">
              At <a href={IMAP_PRESETS.icloud.appPasswordUrl} target="_blank" rel="noreferrer">Apple Account</a> → Sign-In and Security → App-Specific Passwords, make one for Guildhall and paste it here.
            </p>
          )}
          {provider === 'outlook' && (
            <p className="small muted">
              At <a href={IMAP_PRESETS.outlook.appPasswordUrl} target="_blank" rel="noreferrer">Microsoft account security</a>, turn on two-step verification and create an app password.
              Microsoft is phasing out app passwords for Outlook.com, so this may be refused.
            </p>
          )}
          {provider === 'custom' && (
            <>
              <p className="small muted">Your provider’s help pages list these (often “IMAP settings”). Use an app password if it offers one.</p>
              <div className="row">
                <label className="field">
                  <span>IMAP server (reading)</span>
                  <input value={imapServer} onChange={(e) => setImapServer(e.target.value)} placeholder="imap.fastmail.com:993" />
                </label>
                <label className="field">
                  <span>SMTP server (sending)</span>
                  <input value={smtpServer} onChange={(e) => setSmtpServer(e.target.value)} placeholder="smtp.fastmail.com:465" />
                </label>
              </div>
            </>
          )}
          <label className="field">
            <span>App password {initial.secrets?.['app-password'] ? '(saved; leave empty to keep)' : ''}</span>
            <input type="password" autoComplete="new-password" value={appPassword} onChange={(e) => setAppPassword(e.target.value)} placeholder="abcd efgh ijkl mnop" />
          </label>
        </>
      )}

      {kind === 'telegram' && (
        <>
          <p className="small muted">
            In Telegram, message <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, send <code>/newbot</code>, and paste the token it gives you.
            Then message your new bot from your phone and approve yourself in 🔔 Approvals.
          </p>
          <label className="field">
            <span>Bot token {initial.secrets?.['bot-token'] ? '(saved; leave empty to keep)' : ''}</span>
            <input type="password" autoComplete="off" value={botToken} onChange={(e) => setBotToken(e.target.value)} placeholder="123456:ABC…" />
          </label>
          <label className="field">
            <span>Who answers messages to this bot</span>
            <select value={inbox} onChange={(e) => setInbox(e.target.value)}>
              <option value="">Nobody (approvals and notifications only)</option>
              {agents.map((p) => (
                <optgroup key={p.id} label={p.name}>
                  {p.agents.map((a) => (
                    <option key={a.id} value={`${p.id}/${a.id}`}>{a.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={notifyApprovals} onChange={(e) => setNotify(e.target.checked)} /> Send me approval requests here, with buttons
          </label>
        </>
      )}

      {kind === 'mac' && (
        <>
          <p className="small muted">
            Uses the accounts already in this Mac’s Mail, Calendar and Contacts apps (add Gmail, Yahoo, iCloud… in System Settings → Internet Accounts).
            Tick only what this view’s agents should see; make another view for other agents. The first time, macOS asks whether Guildhall may control
            each app: click OK. If you clicked Don’t Allow, switch it on in System Settings → Privacy &amp; Security → Automation.
          </p>
          <Checklist
            title="Mail accounts"
            loading={discovering}
            error={found?.mail.error}
            items={(found?.mail.accounts ?? []).map((a) => ({ name: a.name, note: [a.emails.join(', '), a.enabled ? '' : '(turned off in Mail)'].filter(Boolean).join(' ') }))}
            chosen={mailAccounts}
            onChange={setMailAccounts}
            empty="Mail has no accounts."
          />
          <Checklist
            title="Calendars"
            loading={discovering}
            error={found?.calendars.error}
            items={(found?.calendars.calendars ?? []).map((c) => ({ name: c.name, note: c.writable ? '' : 'read-only' }))}
            chosen={calendars}
            onChange={setCalendars}
            empty="Calendar has no calendars."
          />
          <label className="check">
            <input type="checkbox" checked={allContacts} onChange={(e) => setAllContacts(e.target.checked)} /> All contacts
          </label>
          {!allContacts && (
            <Checklist
              title="Contact groups"
              loading={discovering}
              error={found?.contacts.error}
              items={(found?.contacts.groups ?? []).map((name) => ({ name }))}
              chosen={groups}
              onChange={setGroups}
              empty="Contacts has no groups (or tick All contacts)."
            />
          )}
          <div>
            <button disabled={discovering} onClick={discover}>{discovering ? 'Asking…' : 'Look again'}</button>
          </div>
        </>
      )}

      {kind === 'mcp' && (
        <>
          <p className="small muted">Any MCP server: one you built, or a published one (Slack, Notion, Drive…). Guildhall runs it and relays calls, so agents never see its secrets.</p>
          <div className="row">
            <label className="field">
              <span>Command</span>
              <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
            </label>
          </div>
          <label className="field">
            <span>Arguments (one per line)</span>
            <textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} placeholder={'-y\n@example/mcp-server'} />
          </label>
          <div className="field">
            <span>Environment</span>
            {env.map((r, i) => (
              <div key={i} className="row env-row">
                <input placeholder="NAME" value={r.key} onChange={(e) => setEnv(env.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
                <input
                  type={r.secret ? 'password' : 'text'}
                  placeholder={r.secret && !isNew ? '(saved; leave empty to keep)' : 'value'}
                  value={r.value}
                  onChange={(e) => setEnv(env.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                />
                <label className="check small">
                  <input type="checkbox" checked={r.secret} onChange={(e) => setEnv(env.map((x, j) => (j === i ? { ...x, secret: e.target.checked } : x)))} /> secret
                </label>
                <button className="ghost" onClick={() => setEnv(env.filter((_, j) => j !== i))}>✕</button>
              </div>
            ))}
            <div>
              <button onClick={() => setEnv([...env, { key: '', value: '', secret: true }])}>＋ Variable</button>
            </div>
          </div>
          <label className="field">
            <span>Read-only tools (comma-separated; everything else counts as a write)</span>
            <input value={readTools} onChange={(e) => setReadTools(e.target.value)} placeholder="search, get_file" />
          </label>
        </>
      )}

      <label className="field">
        <span>When an agent wants to send or change something</span>
        <select value={write} onChange={(e) => setWrite(e.target.value as WritePolicy)}>
          {(Object.keys(WRITE_LABELS) as WritePolicy[]).map((w) => (
            <option key={w} value={w}>{WRITE_LABELS[w]}</option>
          ))}
        </select>
        {isGoogle(kind) && write !== 'off' && initial.permissions?.write === 'off' && (
          <small>You’ll need to sign in again to allow {kind === 'gmail' ? 'drafts and sending' : 'creating Docs'}.</small>
        )}
      </label>

      <div className="field">
        <span>Which agents may use it</span>
        {agents.length === 0 && <small>Create a project first; then give its agents access here.</small>}
        <div className="access-grid">
          {agents.map((p) => (
            <div key={p.id} className="access-project">
              <label className="check">
                <input type="checkbox" checked={access.includes(`${p.id}/*`)} onChange={() => toggle(`${p.id}/*`)} /> <strong>{p.name}</strong> <span className="muted small">(every agent)</span>
              </label>
              {!access.includes(`${p.id}/*`) &&
                p.agents.map((a) => (
                  <label key={a.id} className="check sub">
                    <input type="checkbox" checked={access.includes(`${p.id}/${a.id}`)} onChange={() => toggle(`${p.id}/${a.id}`)} /> {a.name} <code className="small">{a.id}</code>
                  </label>
                ))}
            </div>
          ))}
        </div>
      </div>

      {error && <div className="result err">{error}</div>}
      <div className="row-gap" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary-sm" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  );
}
