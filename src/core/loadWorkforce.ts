/** Browser loader: Vite bundles every YAML file under /workforce at build time. */
import { buildWorkforce, SourceFile, Workforce } from './workforce';

const toFiles = (mods: Record<string, string>): SourceFile[] =>
  Object.entries(mods).map(([path, text]) => ({ path, text }));

export function loadWorkforce(): Workforce {
  const specialists = import.meta.glob<string>('/workforce/specialists/*.{yaml,yml}', {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  const projects = import.meta.glob<string>('/workforce/projects/*.{yaml,yml}', {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  return buildWorkforce(toFiles(specialists), toFiles(projects));
}
