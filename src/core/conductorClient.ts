/** Browser client for the local conductor API. */
import type { ProviderInfo, ProviderPrefs, ProviderStatus } from './providers';

export type ProviderRow = ProviderInfo & ProviderStatus;

export async function fetchProviders(): Promise<{ providers: ProviderRow[]; prefs: ProviderPrefs }> {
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
