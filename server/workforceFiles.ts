/** Node loader for workforce YAML (the browser uses import.meta.glob instead). */
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkforce, SourceFile, Workforce } from '../src/core/workforce';

export function readWorkforceFiles(root: string, rel = 'workforce') {
  const read = (dir: string): SourceFile[] => {
    const d = path.join(root, rel, dir);
    if (!fs.existsSync(d)) return [];
    return fs
      .readdirSync(d)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => ({ path: `${rel}/${dir}/${f}`, text: fs.readFileSync(path.join(d, f), 'utf8') }));
  };
  return { specialists: read('specialists'), projects: read('projects') };
}

export function loadWorkforceFromDisk(root: string, rel = 'workforce'): Workforce {
  const f = readWorkforceFiles(root, rel);
  return buildWorkforce(f.specialists, f.projects);
}
