/**
 * Turns first-run setup answers into workforce files. Pure, so it can be tested
 * without a browser or server.
 */
import { DEFAULT_LIMITS, type ProjectDef, type Specialist } from './schema';

export interface StarterPick {
  template: string;
  variant?: string;
}

export interface StarterAnswers {
  projectName: string;
  summary: string;
  spec: string;
  generalistName: string;
  goals: string[];
  team: StarterPick[];
}

export const slug = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';

/** Specialists to copy from the library: the picks plus their sub-teams, recursively. */
export function specialistsToCopy(picks: StarterPick[], library: Map<string, Specialist>): Specialist[] {
  const out = new Map<string, Specialist>();
  const visit = (id: string) => {
    const s = library.get(id);
    if (!s || out.has(id)) return;
    out.set(id, s);
    s.subteam.forEach(visit);
  };
  picks.forEach((p) => visit(p.template));
  return [...out.values()];
}

export function buildStarterProject(a: StarterAnswers): ProjectDef {
  const team = a.team.map((t) => ({
    template: t.template,
    variant: t.variant,
    as: t.variant ? `${t.template}-${t.variant}` : t.template,
  }));
  const ids = new Set<string>();
  const uniqueTeam = team.filter((t) => (ids.has(t.as) ? false : (ids.add(t.as), true)));
  return {
    id: slug(a.projectName),
    kind: 'project',
    name: a.projectName.trim(),
    summary: a.summary.trim(),
    status: 'active',
    color: '#3dd6a3',
    spec: a.spec.trim(),
    limits: DEFAULT_LIMITS,
    generalist: {
      name: a.generalistName.trim() || `${a.projectName.trim()} Lead`,
      emoji: '🧭',
      instructions: '',
      knowledge: [],
      goals: a.goals,
    },
    team: uniqueTeam,
    // Starting wiring: the generalist shares context and priorities; members report back.
    channels: uniqueTeam.flatMap((m) => [
      { from: 'generalist', to: m.as, carries: 'priorities' as const },
      { from: m.as, to: 'generalist', carries: 'reports' as const },
    ]),
  };
}
