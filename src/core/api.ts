/**
 * Client for the dev-server workforce API. When running a static build (no
 * dev server) the call fails and the UI falls back to "copy this YAML".
 */
import { stringify } from 'yaml';

export type CreateResult = { ok: true; file: string } | { ok: false; error: string; yaml?: string };

async function post(url: string, body: unknown): Promise<CreateResult> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, file: json.file };
    if (res.status === 404 && !json.error?.includes('specialist')) throw new Error('no api');
    return { ok: false, error: json.error ?? `HTTP ${res.status}` };
  } catch {
    return { ok: false, error: 'No dev server API (static build). Save this YAML into /workforce yourself:', yaml: stringify(body) };
  }
}

export const api = {
  createSpecialist: (s: unknown) => post('/api/workforce/specialists', s),
  addVariant: (specialistId: string, v: unknown) =>
    post(`/api/workforce/specialists/${encodeURIComponent(specialistId)}/variants`, v),
  createProject: (p: unknown) => post('/api/workforce/projects', p),
};
