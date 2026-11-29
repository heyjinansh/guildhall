/**
 * Adapters that run a task through each provider's official CLI, in
 * non-interactive mode, under the user's own sign-in.
 *
 * Claude Code's flags were checked against `claude --help`. The Codex,
 * Cursor and Gemini invocations follow their public docs but have not been
 * verified in this repo's CI; adjust `args` here if a CLI changes.
 *
 * Prompts are passed as argv (never through a shell), so task text can't
 * inject shell commands.
 */
import { spawn } from 'node:child_process';
import { PROVIDERS, ProviderId } from '../../src/core/providers';
import { isLimitMessage } from './limits';
import type { AdapterResult, ProviderAdapter, TaskRequest } from './router';

interface CliSpec {
  id: ProviderId;
  bin?: string;
  /** Build argv for a task. */
  args(task: TaskRequest): string[];
}

/** CLIs without a system-prompt flag get the instructions prepended to the prompt. */
const withInstructions = (t: TaskRequest) => (t.instructions ? `${t.instructions}\n\n---\n\nTask:\n${t.prompt}` : t.prompt);

export const CLI_SPECS: Record<ProviderId, CliSpec> = {
  'claude-code': {
    id: 'claude-code',
    // In print mode, tools that need permission are refused rather than prompted, which is the
    // safe default for unattended agents.
    args: (t) => ['-p', t.prompt, '--output-format', 'text', ...(t.instructions ? ['--append-system-prompt', t.instructions] : [])],
  },
  codex: { id: 'codex', args: (t) => ['exec', withInstructions(t)] },
  cursor: { id: 'cursor', args: (t) => ['-p', withInstructions(t), '--output-format', 'text'] },
  gemini: { id: 'gemini', args: (t) => ['-p', withInstructions(t)] },
};

const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
const tail = (s: string, n = 2000) => (s.length > n ? `…${s.slice(-n)}` : s);

export function cliAdapter(spec: CliSpec, opts: { timeoutMs?: number } = {}): ProviderAdapter {
  // GUILDHALL_BIN_<ID> (e.g. GUILDHALL_BIN_CLAUDE_CODE) points at a different binary,
  // useful for testing the full flow with a fake CLI.
  const envKey = `GUILDHALL_BIN_${spec.id.toUpperCase().replace(/-/g, '_')}`;
  const bin = spec.bin ?? process.env[envKey] ?? PROVIDERS[spec.id].bin;
  return {
    id: spec.id,
    run(task, onOutput, signal) {
      return new Promise<AdapterResult>((resolve) => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        const done = (r: AdapterResult) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(r);
          }
        };
        const child = spawn(bin, spec.args(task), { cwd: task.cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
        const timer = setTimeout(() => {
          child.kill();
          done({ kind: 'failed', message: `timed out after ${Math.round((opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 60000)} min` });
        }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        signal?.addEventListener('abort', () => {
          child.kill();
          done({ kind: 'failed', message: 'cancelled' });
        });
        child.stdout.on('data', (d: Buffer) => {
          stdout += d;
          onOutput?.(d.toString());
        });
        child.stderr.on('data', (d: Buffer) => (stderr += d));
        child.on('error', (e) => done({ kind: 'failed', message: `could not start ${bin}: ${e.message}`, exitCode: null }));
        child.on('close', (code) => {
          const out = stdout.trim();
          // Some CLIs exit 0 but print only a limit notice; treat a short notice as a limit.
          if (code === 0 && !(out.length < 300 && isLimitMessage(out))) return done({ kind: 'ok', output: out });
          done({ kind: 'failed', message: tail([stderr.trim(), out].filter(Boolean).join('\n')) || `exit code ${code}`, exitCode: code });
        });
      });
    },
  };
}

export function createAdapters(installed: ProviderId[]): Partial<Record<ProviderId, ProviderAdapter>> {
  return Object.fromEntries(installed.map((id) => [id, cliAdapter(CLI_SPECS[id])]));
}
