import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normaliseOrder } from '../../src/core/providers';
import { detectProviders, Exec } from './detect';
import { createConductor } from './plugin';

const fakeExec =
  (installed: Record<string, string>): Exec =>
  async (bin) =>
    bin in installed ? { code: 0, stdout: `${installed[bin]}\n` } : { code: null, stdout: '' };

describe('provider detection', () => {
  it('reports installed CLIs with their version', async () => {
    const s = await detectProviders(fakeExec({ claude: '2.1.0 (Claude Code)', codex: 'codex-cli 0.50.0' }));
    expect(s.find((p) => p.id === 'claude-code')).toEqual({ id: 'claude-code', installed: true, version: '2.1.0 (Claude Code)' });
    expect(s.find((p) => p.id === 'codex')?.installed).toBe(true);
    expect(s.find((p) => p.id === 'cursor')?.installed).toBe(false);
  });
});

describe('provider prefs', () => {
  it('normalises order: dedupes and appends missing providers', () => {
    expect(normaliseOrder(['codex', 'codex', 'claude-code'])).toEqual(['codex', 'claude-code', 'cursor', 'gemini']);
  });

  it('defaults when no file exists, then round-trips to .guildhall/providers.yaml', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-'));
    const c = createConductor(root, fakeExec({}));
    expect((await c.getProviders()).prefs.order).toEqual(['claude-code', 'codex', 'cursor', 'gemini']);
    await c.setPrefs({ order: ['codex', 'claude-code'], disabled: ['gemini'], overrides: { drafter: ['claude-code'] } });
    const { prefs } = await c.getProviders();
    expect(prefs.order).toEqual(['codex', 'claude-code', 'cursor', 'gemini']);
    expect(prefs.disabled).toEqual(['gemini']);
    expect(prefs.overrides).toEqual({ drafter: ['claude-code'] });
    expect(await fs.readFile(path.join(root, '.guildhall/providers.yaml'), 'utf8')).toContain('not committed');
  });

  it('rejects unknown providers', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-'));
    await expect(createConductor(root, fakeExec({})).setPrefs({ order: ['skynet'] })).rejects.toThrow();
  });
});
