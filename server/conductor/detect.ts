/** Finds which provider CLIs are installed by running `<bin> --version`. */
import { spawn } from 'node:child_process';
import { PROVIDER_IDS, ProviderStatus } from '../../src/core/providers';
import { binFor } from './bins';

export type Exec = (bin: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string }>;

export const realExec: Exec = (bin, args, timeoutMs) =>
  new Promise((resolve) => {
    let stdout = '';
    let done = false;
    const finish = (code: number | null) => {
      if (!done) {
        done = true;
        resolve({ code, stdout });
      }
    };
    try {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const timer = setTimeout(() => {
        child.kill();
        finish(null);
      }, timeoutMs);
      child.stdout.on('data', (d) => (stdout += d));
      child.on('error', () => {
        clearTimeout(timer);
        finish(null); // ENOENT: not installed
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        finish(code);
      });
    } catch {
      finish(null);
    }
  });

export async function detectProviders(exec: Exec = realExec): Promise<ProviderStatus[]> {
  return Promise.all(
    PROVIDER_IDS.map(async (id) => {
      const { code, stdout } = await exec(binFor(id), ['--version'], 5000);
      const installed = code === 0;
      const version = installed ? stdout.trim().split('\n')[0]?.slice(0, 80) || undefined : undefined;
      return { id, installed, version };
    }),
  );
}
