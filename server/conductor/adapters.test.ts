import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI_SPECS, cliAdapter } from './adapters';

/** Write a tiny fake CLI so the adapter's process handling is tested for real. */
async function fakeCli(body: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-cli-'));
  const bin = path.join(dir, 'fake-cli');
  await fs.writeFile(bin, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return bin;
}

const spec = (bin: string) => ({ id: 'claude-code' as const, bin, args: (t: { prompt: string }) => [t.prompt] });

describe('cli adapter', () => {
  it('returns stdout and streams chunks on success', async () => {
    const bin = await fakeCli(`process.stdout.write('echo: ' + process.argv[2])`);
    const chunks: string[] = [];
    const r = await cliAdapter(spec(bin)).run({ prompt: 'hello; rm -rf /' }, (c) => chunks.push(c));
    expect(r).toEqual({ kind: 'ok', output: 'echo: hello; rm -rf /' }); // passed as argv, not a shell
    expect(chunks.join('')).toBe('echo: hello; rm -rf /');
  });

  it('reports failures with stderr and exit code', async () => {
    const bin = await fakeCli(`console.error('Usage limit reached. Try again in 2 hours.'); process.exit(1)`);
    expect(await cliAdapter(spec(bin)).run({ prompt: 'x' })).toMatchObject({ kind: 'failed', exitCode: 1, message: expect.stringMatching(/Usage limit/) });
  });

  it('treats a short limit notice on exit 0 as a failure', async () => {
    const bin = await fakeCli(`console.log("You've hit your usage limit.")`);
    expect((await cliAdapter(spec(bin)).run({ prompt: 'x' })).kind).toBe('failed');
  });

  it('reports a missing binary', async () => {
    expect(await cliAdapter(spec('/nonexistent/guildhall-cli')).run({ prompt: 'x' })).toMatchObject({ kind: 'failed', message: expect.stringMatching(/could not start/) });
  });

  it('times out', async () => {
    const bin = await fakeCli(`setTimeout(() => {}, 10000)`);
    expect(await cliAdapter(spec(bin), { timeoutMs: 300 }).run({ prompt: 'x' })).toMatchObject({ kind: 'failed', message: expect.stringMatching(/timed out/) });
  });

  it('builds Claude Code args with the system prompt flag', () => {
    expect(CLI_SPECS['claude-code'].args({ prompt: 'do it', instructions: 'You are X' })).toEqual([
      '-p', 'do it', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--append-system-prompt', 'You are X',
    ]);
    expect(CLI_SPECS.codex.args({ prompt: 'do it', instructions: 'You are X' })[1]).toMatch(/You are X[\s\S]*Task:\ndo it/);
  });

  it('reads Claude Code stream-json: steps live, the final answer as output', async () => {
    const fixture = await fs.readFile(path.join(import.meta.dirname, 'fixtures/claude-stream.jsonl'), 'utf8');
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'gh-stream-')), 'out.jsonl');
    await fs.writeFile(file, fixture);
    const bin = await fakeCli(`process.stdout.write(require('fs').readFileSync(${JSON.stringify(file)}, 'utf8'))`);
    const steps: unknown[] = [];
    const r = await cliAdapter({ ...CLI_SPECS['claude-code'], bin }).run({ prompt: 'x' }, undefined, undefined, (u) => steps.push(u));
    expect(r).toMatchObject({ kind: 'ok', output: expect.stringContaining('391'), steps: [expect.objectContaining({ kind: 'tool', title: 'Bash', result: '391' })] });
    expect(steps.length).toBeGreaterThan(3);
  });
});
