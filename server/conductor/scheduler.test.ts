import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRef } from '../../src/core/connections';
import { RunRecord, Scheduler } from './scheduler';
import type { TaskOutcome } from './service';

const schedulers: Scheduler[] = [];
afterEach(() => schedulers.splice(0).forEach((s) => s.stop()));

const brief = { id: 'brief', name: 'Morning brief', project: 'inbox', agent: 'generalist', prompt: 'What needs me?', every: 'weekdays 7:30', deliver: ['phone'] };

async function setup(opts: { now: Date; root?: string; ask?: (a: AgentRef, p: string) => Promise<TaskOutcome> }) {
  const root = opts.root ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'guildhall-sched-')));
  const clock = { now: opts.now };
  const asked: string[] = [];
  const delivered: string[] = [];
  const logs: string[] = [];
  const s = new Scheduler({
    root,
    ask: opts.ask ?? (async (_a, p) => (asked.push(p), { ok: true, text: 'Two emails need you.', provider: 'claude-code' as const })),
    deliver: async (c, text) => (delivered.push(`${c}: ${text}`), 'Sent to 1 person(s) on Phone.'),
    findAgent: (a) => (a.projectId === 'inbox' && a.agentId === 'generalist' ? 'Inbox lead' : undefined),
    isDeliverable: (c) => c === 'phone',
    now: () => clock.now,
    log: (m) => logs.push(m),
  });
  schedulers.push(s);
  return { s, root, clock, asked, delivered, logs };
}

const settle = () => new Promise((r) => setTimeout(r, 20));
const readLog = async (root: string) =>
  (await fs.readFile(path.join(root, '.guildhall/runs.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));

describe('scheduler', () => {
  it('runs a due schedule once, logs it and delivers the result', async () => {
    const { s, root, clock, asked, delivered } = await setup({ now: new Date(2026, 10, 30, 7, 0) }); // Mon 7:00
    s.start();
    await s.save(brief);
    expect(s.list().schedules[0].nextRun).toBe(new Date(2026, 10, 30, 7, 30).toISOString());

    clock.now = new Date(2026, 10, 30, 7, 30, 20);
    await s.tick();
    await s.tick();
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/scheduled task[\s\S]*What needs me\?/);
    expect(delivered).toEqual(['phone: ⏰ Morning brief\n\nTwo emails need you.']);
    const [rec] = (await readLog(root)) as RunRecord[];
    expect(rec).toMatchObject({ scheduleId: 'brief', trigger: 'schedule', ok: true, provider: 'claude-code', result: 'Two emails need you.' });
    expect(s.list().schedules[0]).toMatchObject({ nextRun: new Date(2026, 11, 1, 7, 30).toISOString(), lastRun: { ok: true } });
  });

  it('never runs the same schedule twice at once', async () => {
    let finish!: () => void;
    let calls = 0;
    const ask = () => (calls++, new Promise<TaskOutcome>((r) => (finish = () => r({ ok: true, text: 'done' }))));
    const { s, clock } = await setup({ now: new Date(2026, 10, 30, 7, 0), ask });
    s.start();
    await s.save({ ...brief, every: 'every 5m' });
    clock.now = new Date(2026, 10, 30, 7, 5);
    await s.tick();
    expect(() => s.runNow('brief')).toThrow(/already running/);
    clock.now = new Date(2026, 10, 30, 7, 10);
    await s.tick();
    expect(calls).toBe(1);
    finish();
    await settle();
    await s.tick(); // 7:10 is now due and on time
    expect(calls).toBe(2);
  });

  it('skips and logs runs missed while Guildhall was off', async () => {
    const first = await setup({ now: new Date(2026, 10, 30, 7, 30) });
    first.s.start();
    await first.s.save(brief);
    await first.s.runNow('brief'); // manual runs don't count as a slot
    first.s.stop();

    const again = await setup({ now: new Date(2026, 10, 30, 7, 31), root: first.root });
    // No scheduled run in the log yet: a freshly started scheduler starts from now.
    again.s.start();
    expect(again.s.list().schedules[0].nextRun).toBe(new Date(2026, 11, 1, 7, 30).toISOString());
    again.clock.now = new Date(2026, 11, 1, 7, 30);
    await again.s.tick();
    await settle();
    expect(again.asked).toHaveLength(1);
    again.s.stop();

    // Off from Tuesday's run until Thursday 9:00: Wednesday and Thursday were missed.
    const later = await setup({ now: new Date(2026, 11, 3, 9, 0), root: first.root });
    later.s.start();
    await settle();
    expect(later.asked).toHaveLength(0);
    expect(later.logs.join()).toMatch(/skipped 2 missed run/);
    const log = await readLog(first.root);
    expect(log.at(-1)).toMatchObject({ scheduleId: 'brief', skipped: 2 });
    expect(later.s.list().schedules[0]).toMatchObject({ nextRun: new Date(2026, 11, 4, 7, 30).toISOString(), lastSkip: { skipped: 2 } });
  });

  it('does not run disabled schedules, but Run now still works', async () => {
    const { s, clock, asked } = await setup({ now: new Date(2026, 10, 30, 7, 0) });
    s.start();
    await s.save({ ...brief, enabled: false });
    clock.now = new Date(2026, 10, 30, 7, 30);
    await s.tick();
    await settle();
    expect(asked).toHaveLength(0);
    expect(s.list().schedules[0].nextRun).toBeNull();
    const rec = await s.runNow('brief');
    expect(rec).toMatchObject({ trigger: 'manual', ok: true });
  });

  it('refuses unknown agents and non-Telegram delivery', async () => {
    const { s } = await setup({ now: new Date(2026, 10, 30, 7, 0) });
    s.start();
    await expect(s.save({ ...brief, agent: 'nobody' })).rejects.toThrow(/no agent nobody/);
    await expect(s.save({ ...brief, deliver: ['work-gmail'] })).rejects.toThrow(/Telegram/);
    await expect(s.save({ ...brief, every: 'sometimes' })).rejects.toThrow(/every/);
  });
});
