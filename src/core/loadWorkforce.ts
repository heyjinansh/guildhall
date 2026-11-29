/** Browser loader: Vite bundles the YAML under /workforce and /demo/workforce at build time. */
import { buildWorkforce, SourceFile, Workforce } from './workforce';

export type Mode = 'demo' | 'mine';

const toFiles = (mods: Record<string, string>): SourceFile[] =>
  Object.entries(mods).map(([path, text]) => ({ path, text }));

// Note: Vite requires import.meta.glob options to be inline object literals.
export function loadWorkforces(): Record<Mode, Workforce> {
  return {
    mine: buildWorkforce(
      toFiles(import.meta.glob<string>('/workforce/specialists/*.{yaml,yml}', { query: '?raw', import: 'default', eager: true })),
      toFiles(import.meta.glob<string>('/workforce/projects/*.{yaml,yml}', { query: '?raw', import: 'default', eager: true })),
    ),
    demo: buildWorkforce(
      toFiles(import.meta.glob<string>('/demo/workforce/specialists/*.{yaml,yml}', { query: '?raw', import: 'default', eager: true })),
      toFiles(import.meta.glob<string>('/demo/workforce/projects/*.{yaml,yml}', { query: '?raw', import: 'default', eager: true })),
    ),
  };
}

/** True when the user hasn't defined anything yet: the cue for first-run setup. */
export const isEmpty = (wf: Workforce) => wf.specialists.size === 0 && wf.projects.length === 0;

/** Fetch the user's workforce from the local conductor (live, unlike the build-time glob). */
export async function fetchMyWorkforce(): Promise<Workforce> {
  const res = await fetch('/api/workforce/');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const f = (await res.json()) as { specialists: SourceFile[]; projects: SourceFile[] };
  return buildWorkforce(f.specialists, f.projects);
}
