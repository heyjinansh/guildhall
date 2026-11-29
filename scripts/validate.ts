/** `npm run validate` — checks every file in /workforce without starting the app. */
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkforce, SourceFile } from '../src/core/workforce';

const root = path.resolve(import.meta.dirname, '..', 'workforce');
const read = (dir: string): SourceFile[] => {
  const d = path.join(root, dir);
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ path: `workforce/${dir}/${f}`, text: fs.readFileSync(path.join(d, f), 'utf8') }));
};

const wf = buildWorkforce(read('specialists'), read('projects'));
const variants = [...wf.specialists.values()].reduce((n, s) => n + s.variants.length, 0);
console.log(`${wf.specialists.size} specialists (${variants} variants), ${wf.projects.length} projects`);
for (const p of wf.projects) console.log(`  ${p.def.name}: ${p.agents.length} agents, ${p.channels.length} channels`);
if (wf.errors.length) {
  console.error(`\n${wf.errors.length} problem(s):\n${wf.errors.join('\n')}`);
  process.exit(1);
}
console.log('✓ workforce is valid');
