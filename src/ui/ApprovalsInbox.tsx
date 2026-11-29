/** Everything agents asked for that needs your say-so: sending email, reading other vaults, new kinds of specialist, new Telegram users. */
import { useCallback, useEffect, useState } from 'react';
import { useLive } from '../state/store';

interface Request {
  id: string;
  at: string;
  kind: 'read' | 'new-specialist' | 'action' | 'pair';
  projectId: string;
  agentId: string;
  target?: string;
  summary: string;
  reason?: string;
  details?: string;
  result?: string;
  status: 'pending' | 'approved' | 'denied';
  decision?: 'once' | 'always' | 'deny';
}

const KIND_LABEL: Record<Request['kind'], string> = {
  action: '✋ Action',
  read: '🔐 Vault access',
  'new-specialist': '🆕 New specialist',
  pair: '🤝 New Telegram user',
};

export function useApprovals() {
  const [requests, setRequests] = useState<Request[]>([]);
  const log = useLive((s) => s.log);
  const load = useCallback(() => {
    fetch('/api/approvals/')
      .then((r) => (r.ok ? r.json() : { requests: [] }))
      .then((d) => setRequests(d.requests ?? []))
      .catch(() => {});
  }, []);
  // Reload whenever an approval event arrives.
  const lastApproval = log.find((e) => e.type === 'approval');
  useEffect(load, [load, lastApproval]);
  return { requests, pending: requests.filter((r) => r.status === 'pending'), reload: load };
}

export function ApprovalsInbox({ requests, reload, onClose }: { requests: Request[]; reload: () => void; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const decide = async (id: string, decision: 'once' | 'always' | 'deny') => {
    setError(null);
    const res = await fetch(`/api/approvals/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
    reload();
  };
  const pending = requests.filter((r) => r.status === 'pending');
  const decided = requests.filter((r) => r.status !== 'pending').slice(0, 15);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Approvals">
        <header>
          <strong>Approvals</strong>
          <button className="ghost" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="modal-body">
          <p className="muted">
            Agents can’t send or change anything in your connected accounts, move information between unrelated projects, or
            create new kinds of specialist without you. If you paired a Telegram bot, these also arrive on your phone.
          </p>
          {error && <div className="result err">{error}</div>}
          {pending.length === 0 && <p>Nothing waiting for you.</p>}
          <ul className="approvals">
            {pending.map((r) => (
              <li key={r.id} className="approval">
                <div className="approval-kind">{KIND_LABEL[r.kind]}</div>
                <div className="approval-summary">{r.summary}</div>
                <div className="muted small">
                  Asked by <code>{r.agentId}</code> in <code>{r.projectId}</code> · {new Date(r.at).toLocaleString()}
                </div>
                {r.reason && <div className="approval-reason">“{r.reason}”</div>}
                {r.details && <div className="approval-details">{r.details}</div>}
                <div className="approval-actions">
                  <button onClick={() => decide(r.id, 'deny')}>Deny</button>
                  {r.kind === 'read' || r.kind === 'action' ? (
                    <>
                      <button onClick={() => decide(r.id, 'once')}>Allow once</button>
                      <button className="primary-sm" onClick={() => decide(r.id, 'always')}>Always allow</button>
                    </>
                  ) : (
                    <button className="primary-sm" onClick={() => decide(r.id, 'once')}>Approve</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {decided.length > 0 && (
            <>
              <h3>Recent decisions</h3>
              <ul className="approvals decided">
                {decided.map((r) => (
                  <li key={r.id}>
                    <span className={r.status === 'approved' ? 'ok' : 'warn'}>{r.status === 'approved' ? (r.decision === 'always' ? 'Always allowed' : 'Allowed') : 'Denied'}</span>{' '}
                    {r.summary}
                    {r.result && <div className="muted small">→ {r.result}</div>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
