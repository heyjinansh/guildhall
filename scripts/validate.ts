/** `npm run validate` — checks your workforce and the demo workforce without starting the app. */
import fs from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { ScheduleSchema } from '../src/core/schedules';
import { buildWorkforce, SourceFile } from '../src/core/workforce';

const repo = path.resolve(import.meta.dirname, '..');

function load(rel: string) {
  const read = (dir: string): SourceFile[] => {
    const d = path.join(repo, rel, dir);
    if (!fs.existsSync(d)) return [];
    return fs
      .readdirSync(d)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => ({ path: `${rel}/${dir}/${f}`, text: fs.readFileSync(path.join(d, f), 'utf8') }));
  };
  return buildWorkforce(read('specialists'), read('projects'));
}

let failed = false;
for (const rel of ['workforce', 'demo/workforce']) {
  const wf = load(rel);
  const variants = [...wf.specialists.values()].reduce((n, s) => n + s.variants.length, 0);
  console.log(`${rel}: ${wf.specialists.size} specialists (${variants} variants), ${wf.projects.length} projects`);
  for (const p of wf.projects) console.log(`  ${p.def.name}: ${p.agents.length} agents, ${p.channels.length} channels`);
  if (wf.errors.length) {
    failed = true;
    console.error(`  ${wf.errors.length} problem(s):\n  ${wf.errors.join('\n  ')}`);
  }
}
// Schedules: each file must parse; its agent must exist in your workforce.
const mine = load('workforce');
const schedDir = path.join(repo, 'workforce', 'schedules');
const schedFiles = fs.existsSync(schedDir) ? fs.readdirSync(schedDir).filter((f) => /\.ya?ml$/.test(f)) : [];
if (schedFiles.length) console.log(`workforce/schedules: ${schedFiles.length} schedule(s)`);
for (const f of schedFiles) {
  const r = ScheduleSchema.safeParse(parseDocument(fs.readFileSync(path.join(schedDir, f), 'utf8')).toJS());
  const problem = !r.success
    ? r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    : !mine.projects.find((p) => p.def.id === r.data.project)?.agents.some((a) => a.id === r.data.agent)
      ? `no agent ${r.data.project}/${r.data.agent} in your workforce`
      : null;
  if (problem) {
    failed = true;
    console.error(`  schedules/${f}: ${problem}`);
  }
}
if (failed) process.exit(1);
console.log('✓ valid');
