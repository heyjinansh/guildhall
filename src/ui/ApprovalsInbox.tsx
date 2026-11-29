/** Everything agents asked for that needs your say-so: reading other vaults, new kinds of specialist. */
import { useCallback, useEffect, useState } from 'react';
import { useLive } from '../state/store';

interface Request {
  id: string;
  at: string;
  kind: 'read' | 'new-specialist';
  projectId: string;
  agentId: string;
  target?: string;
  summary: string;
  reason?: string;
  status: 'pending' | 'approved' | 'denied';
  decision?: 'once' | 'always' | 'deny';
}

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
            Agents can’t move information between unrelated projects, or create new kinds of specialist, without you.
          </p>
          {error && <div className="result err">{error}</div>}
          {pending.length === 0 && <p>Nothing waiting for you.</p>}
          <ul className="approvals">
            {pending.map((r) => (
              <li key={r.id} className="approval">
                <div className="approval-kind">{r.kind === 'read' ? '🔐 Vault access' : '🆕 New specialist'}</div>
                <div className="approval-summary">{r.summary}</div>
                <div className="muted small">
                  Asked by <code>{r.agentId}</code> in <code>{r.projectId}</code> · {new Date(r.at).toLocaleString()}
                </div>
                {r.reason && <div className="approval-reason">“{r.reason}”</div>}
                <div className="approval-actions">
                  <button onClick={() => decide(r.id, 'deny')}>Deny</button>
                  {r.kind === 'read' ? (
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
