/** `npm run validate` — checks your workforce and the demo workforce without starting the app. */
import fs from 'node:fs';
import path from 'node:path';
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
if (failed) process.exit(1);
console.log('✓ valid');
