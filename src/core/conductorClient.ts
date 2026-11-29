/** Browser client for the local conductor API. */
import type { ProviderId, ProviderInfo, ProviderPrefs, ProviderStatus } from './providers';

export type ProviderRow = ProviderInfo & ProviderStatus;

export interface ProviderUsage {
  runs: number;
  limitHits: number;
  failures: number;
  exhaustedUntil?: number;
  lastError?: { at: number; outcome: 'limited' | 'unavailable' | 'error'; message: string };
}

export interface TestResult {
  ok: boolean;
  verdict: 'working' | 'limited' | 'unavailable' | 'error';
  output?: string;
  message?: string;
  exitCode?: number | null;
  ms: number;
}

export async function testProvider(id: ProviderId): Promise<TestResult> {
  const res = await fetch(`/api/providers/${id}/test`, { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function resetProvider(id: ProviderId): Promise<void> {
  await fetch(`/api/providers/${id}/reset`, { method: 'POST' });
}

export async function fetchProviders(): Promise<{
  providers: ProviderRow[];
  prefs: ProviderPrefs;
  usage?: Partial<Record<ProviderId, ProviderUsage>>;
}> {
  const res = await fetch('/api/providers/');
  if (!res.ok) throw new Error(`conductor unavailable (HTTP ${res.status})`);
  return res.json();
}

export async function savePrefs(prefs: ProviderPrefs): Promise<ProviderPrefs> {
  const res = await fetch('/api/providers/prefs', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(prefs),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}
