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
import type { ProviderId } from '../../src/core/providers';
import { binFor } from './bins';
import { isLimitMessage } from './limits';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AdapterResult, McpLaunch, ProviderAdapter, TaskRequest } from './router';
import { ClaudeStream } from './streamJson';

interface CliSpec {
  id: ProviderId;
  bin?: string;
  /** Build argv for a task. */
  args(task: TaskRequest): string[];
  /** Write any per-run config files into the working directory before starting. */
  prepare?(task: TaskRequest): Promise<void>;
  /** Output is Claude Code stream-json: parse it into steps (thinking, tools, text). */
  streamJson?: boolean;
}

const mcpServers = (m: McpLaunch) => ({ mcpServers: { guildhall: { command: m.command, args: m.args, env: m.env } } });
const toml = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(toml).join(', ')}]` : typeof v === 'object' && v ? `{ ${Object.entries(v).map(([k, x]) => `${k} = ${toml(x)}`).join(', ')} }` : JSON.stringify(v);

async function writeJson(dir: string, rel: string, data: unknown) {
  const file = path.join(dir, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

/** CLIs without a system-prompt flag get the instructions prepended to the prompt. */
const withInstructions = (t: TaskRequest) => (t.instructions ? `${t.instructions}\n\n---\n\nTask:\n${t.prompt}` : t.prompt);

export const CLI_SPECS: Record<ProviderId, CliSpec> = {
  'claude-code': {
    id: 'claude-code',
    streamJson: true,
    // In print mode, tools that need permission are refused rather than prompted, which is the
    // safe default for unattended agents.
    // --mcp-config and --allowedTools take several values, so they go last.
    args: (t) => [
      // stream-json shows the agent's thinking and tool calls as they happen.
      '-p', t.prompt, '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(t.instructions ? ['--append-system-prompt', t.instructions] : []),
      ...(t.mcp ? ['--mcp-config', JSON.stringify(mcpServers(t.mcp)), '--allowedTools', 'mcp__guildhall'] : []),
    ],
  },
  // Codex reads MCP servers from config; -c overrides it for this run (unverified).
  codex: {
    id: 'codex',
    args: (t) => [
      ...(t.mcp
        ? ['-c', `mcp_servers.guildhall.command=${toml(t.mcp.command)}`, '-c', `mcp_servers.guildhall.args=${toml(t.mcp.args)}`, '-c', `mcp_servers.guildhall.env=${toml(t.mcp.env)}`]
        : []),
      'exec', withInstructions(t),
    ],
  },
  // Cursor and Gemini read project-level MCP config from the working directory (unverified).
  cursor: {
    id: 'cursor',
    args: (t) => ['-p', withInstructions(t), '--output-format', 'text'],
    prepare: async (t) => {
      if (t.mcp && t.cwd) await writeJson(t.cwd, '.cursor/mcp.json', mcpServers(t.mcp));
    },
  },
  gemini: {
    id: 'gemini',
    args: (t) => ['-p', withInstructions(t)],
    prepare: async (t) => {
      if (t.mcp && t.cwd) await writeJson(t.cwd, '.gemini/settings.json', mcpServers(t.mcp));
    },
  },
};

const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
const tail = (s: string, n = 2000) => (s.length > n ? `…${s.slice(-n)}` : s);

export function cliAdapter(spec: CliSpec, opts: { timeoutMs?: number } = {}): ProviderAdapter {
  const bin = spec.bin ?? binFor(spec.id);
  return {
    id: spec.id,
    async run(task, onOutput, signal, onStep) {
      await spec.prepare?.(task).catch(() => {});
      return new Promise<AdapterResult>((resolve) => {
        let stdout = '';
        let stderr = '';
        const stream = spec.streamJson ? new ClaudeStream() : undefined;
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
          if (!stream) return onOutput?.(d.toString());
          const before = stream.textSoFar.length;
          for (const u of stream.push(d.toString())) onStep?.(u);
          if (stream.textSoFar.length > before) onOutput?.(stream.textSoFar.slice(before));
        });
        child.stderr.on('data', (d: Buffer) => (stderr += d));
        child.on('error', (e) => done({ kind: 'failed', message: `could not start ${bin}: ${e.message}`, exitCode: null }));
        child.on('close', (code) => {
          if (stream) {
            for (const u of stream.end()) onStep?.(u);
            const final = stream.final;
            const text = (final?.text ?? stream.textSoFar).trim();
            if (code === 0 && final && !final.isError && !(text.length < 300 && isLimitMessage(text))) return done({ kind: 'ok', output: text, steps: stream.all() });
            return done({ kind: 'failed', message: tail([stderr.trim(), text].filter(Boolean).join('\n')) || `exit code ${code}`, exitCode: code });
          }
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
