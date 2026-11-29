/** Reads and writes .guildhall/providers.yaml: per-user, gitignored. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { normaliseOrder, ProviderPrefs, ProviderPrefsSchema } from '../../src/core/providers';

export const prefsPath = (root: string) => path.join(root, '.guildhall', 'providers.yaml');

export async function readPrefs(root: string): Promise<ProviderPrefs> {
  try {
    const p = ProviderPrefsSchema.parse(parse(await fs.readFile(prefsPath(root), 'utf8')) ?? {});
    return { ...p, order: normaliseOrder(p.order) };
  } catch {
    return ProviderPrefsSchema.parse({});
  }
}

export async function writePrefs(root: string, input: unknown): Promise<ProviderPrefs> {
  const p = ProviderPrefsSchema.parse(input);
  const prefs = { ...p, order: normaliseOrder(p.order) };
  await fs.mkdir(path.dirname(prefsPath(root)), { recursive: true });
  await fs.writeFile(
    prefsPath(root),
    `# Your AI provider preferences. Local to this machine; not committed.\n${stringify(prefs)}`,
  );
  return prefs;
}
