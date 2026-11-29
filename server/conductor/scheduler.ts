/**
 * Runs schedules (workforce/schedules/*.yaml): every 30 seconds it starts any
 * run that is due, through the same path as a task you give an agent yourself.
 *
 * - One run per schedule at a time. While one is still going, later slots wait;
 *   if they end up too late they are skipped like any other missed run.
 * - Runs missed while the Mac was asleep or Guildhall was off are skipped and
 *   logged, never fired all at once when it comes back.
 * - Every run and skip is appended to .guildhall/runs.jsonl.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseDocument, stringify } from 'yaml';
import type { AgentRef } from '../../src/core/connections';
import { decideTick, nextRun, parseEvery, Schedule, ScheduleSchema, ScheduleSpec } from '../../src/core/schedules';
import { HttpError } from '../http';
import type { TaskOutcome } from './service';

export const TICK_MS = 30_000;
/** How much of each result the run log keeps. */
const RESULT_CHARS = 2000;
const HISTORY = 20;

export interface RunRecord {
  scheduleId: string;
  trigger: 'schedule' | 'manual';
  /** The slot this run was for (scheduled runs only). */
  scheduledFor?: string;
  start: string;
  end: string;
  ok: boolean;
  provider?: string;
  result: string;
  /** What happened to each delivery, e.g. "Sent to 1 person(s) on My phone." */
  delivered?: string[];
}

export interface SkipRecord {
  scheduleId: string;
  skipped: number;
  /** The missed slots (first and last, if many). */
  missed: string[];
  at: string;
}

type LogRecord = RunRecord | SkipRecord;
const isSkip = (r: LogRecord): r is SkipRecord => 'skipped' in r;

export interface SchedulerDeps {
  root: string;
  /** Run a task on an agent and wait for the answer (waits if the agent is busy). */
  ask(agent: AgentRef, prompt: string): Promise<TaskOutcome>;
  /** Send text to a Telegram connection's paired users; returns what happened. */
  deliver(connectionId: string, text: string): Promise<string>;
  /** The agent's display name, or undefined if there is no such agent. */
  findAgent(agent: AgentRef): string | undefined;
  /** Is this a Telegram connection results can be delivered to? */
  isDeliverable(connectionId: string): boolean;
  now?: () => Date;
  log?: (msg: string) => void;
}

interface Entry {
  def: Schedule;
  file: string;
  json: string;
  spec: ScheduleSpec;
  /** The next slot to run (null: never). */
  due: Date | null;
}

export class Scheduler {
  private entries = new Map<string, Entry>();
  private running = new Set<string>();
  private history = new Map<string, LogRecord[]>();
  /** The last slot each schedule ran or skipped, read from the run log at startup. */
  private lastSlot = new Map<string, Date>();
  private timer?: ReturnType<typeof setInterval>;
  private loaded = false;
  private ticking = false;
  errors: string[] = [];
  private now: () => Date;
  private log: (msg: string) => void;

  constructor(private d: SchedulerDeps) {
    this.now = d.now ?? (() => new Date());
    this.log = d.log ?? ((m) => console.warn(`[guildhall] ${m}`));
  }

  get dir() {
    return path.join(this.d.root, 'workforce', 'schedules');
  }

  get logFile() {
    return path.join(this.d.root, '.guildhall', 'runs.jsonl');
  }

  /** Read the run log, load schedule files and check every 30 s. */
  start() {
    this.readLog();
    this.reload();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  stop() {
    clearInterval(this.timer);
  }

  private readLog() {
    let text = '';
    try {
      text = fs.readFileSync(this.logFile, 'utf8');
    } catch {
      return;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        this.remember(JSON.parse(line) as LogRecord);
      } catch {
        /* a torn line from a crash: ignore it */
      }
    }
  }

  private remember(r: LogRecord) {
    const h = this.history.get(r.scheduleId) ?? [];
    h.push(r);
    this.history.set(r.scheduleId, h.slice(-HISTORY));
    const slot = isSkip(r) ? r.missed[r.missed.length - 1] : r.scheduledFor;
    if (slot) this.lastSlot.set(r.scheduleId, new Date(slot));
  }

  private async append(r: LogRecord) {
    this.remember(r);
    try {
      await fsp.mkdir(path.dirname(this.logFile), { recursive: true });
      await fsp.appendFile(this.logFile, JSON.stringify(r) + '\n');
    } catch (e) {
      this.log(`could not write the run log: ${(e as Error).message}`);
    }
  }

  /** (Re)load schedule files. Unchanged schedules keep their next run. */
  reload() {
    const first = !this.loaded;
    this.loaded = true;
    const seen = new Set<string>();
    this.errors = [];
    const files = fs.existsSync(this.dir) ? fs.readdirSync(this.dir).filter((f) => /\.ya?ml$/.test(f)) : [];
    for (const f of files) {
      const file = path.join(this.dir, f);
      let def: Schedule;
      try {
        const r = ScheduleSchema.safeParse(parseDocument(fs.readFileSync(file, 'utf8')).toJS());
        if (!r.success) {
          this.errors.push(`schedules/${f}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
          continue;
        }
        def = r.data;
      } catch (e) {
        this.errors.push(`schedules/${f}: ${(e as Error).message}`);
        continue;
      }
      if (seen.has(def.id)) {
        this.errors.push(`schedules/${f}: duplicate id "${def.id}"`);
        continue;
      }
      seen.add(def.id);
      const json = JSON.stringify(def);
      const old = this.entries.get(def.id);
      if (old?.json === json) continue;
      const spec = parseEvery(def.every);
      // At startup, carry on from the last slot in the run log, so runs missed while
      // Guildhall was off are noticed (and skipped). New or edited schedules start from now.
      const from = (first && this.lastSlot.get(def.id)) || this.now();
      this.entries.set(def.id, { def, file, json, spec, due: nextRun(spec, from) });
    }
    for (const id of this.entries.keys()) if (!seen.has(id)) this.entries.delete(id);
  }

  /** Start whatever is due. Called every 30 s; safe to call any time. */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const e of this.entries.values()) {
        if (!e.def.enabled || this.running.has(e.def.id)) continue;
        for (let i = 0; i < 3; i++) {
          const d = decideTick(e.spec, e.due, this.now());
          if (d.action === 'wait') break;
          e.due = d.next;
          if (d.action === 'skip') {
            const missed = d.missed.length > 2 ? [d.missed[0], d.missed[d.missed.length - 1]] : d.missed;
            this.log(`schedule ${e.def.id}: skipped ${d.missed.length} missed run(s) from ${d.missed[0].toLocaleString()} (Guildhall was off or the Mac was asleep)`);
            await this.append({ scheduleId: e.def.id, skipped: d.missed.length, missed: missed.map((m) => m.toISOString()), at: this.now().toISOString() });
            continue;
          }
          void this.run(e.def, 'schedule', d.scheduledFor);
          break;
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private promptFor(def: Schedule) {
    const delivered = def.deliver.length ? ' It is sent to them on Telegram as it is, so keep it plain text and to the point.' : '';
    return [
      `This is a scheduled task ("${def.name}", ${def.every}), run automatically; nobody is watching live. Your whole reply is the result the user reads.${delivered}`,
      def.prompt,
    ].join('\n\n---\n\n');
  }

  private async run(def: Schedule, trigger: RunRecord['trigger'], scheduledFor?: Date): Promise<RunRecord> {
    this.running.add(def.id);
    const start = this.now();
    try {
      let outcome: TaskOutcome;
      try {
        outcome = await this.d.ask({ projectId: def.project, agentId: def.agent }, this.promptFor(def));
      } catch (e) {
        outcome = { ok: false, text: (e as Error).message };
      }
      const delivered: string[] = [];
      if (def.deliver.length) {
        const text = outcome.ok ? `⏰ ${def.name}\n\n${outcome.text}` : `⚠️ ${def.name} didn't finish:\n\n${outcome.text}`;
        for (const c of def.deliver) {
          try {
            delivered.push(await this.d.deliver(c, text));
          } catch (e) {
            delivered.push(`${c}: ${(e as Error).message}`);
          }
        }
      }
      const rec: RunRecord = {
        scheduleId: def.id,
        trigger,
        ...(scheduledFor ? { scheduledFor: scheduledFor.toISOString() } : {}),
        start: start.toISOString(),
        end: this.now().toISOString(),
        ok: outcome.ok,
        ...(outcome.provider ? { provider: outcome.provider } : {}),
        result: outcome.text.slice(0, RESULT_CHARS),
        ...(delivered.length ? { delivered } : {}),
      };
      await this.append(rec);
      return rec;
    } finally {
      this.running.delete(def.id);
    }
  }

  // ------------------------------------------------------------ HTTP API

  list() {
    return {
      schedules: [...this.entries.values()].map((e) => {
        const h = this.history.get(e.def.id) ?? [];
        const lastRun = [...h].reverse().find((r): r is RunRecord => !isSkip(r));
        const lastSkip = [...h].reverse().find(isSkip);
        const agent = { projectId: e.def.project, agentId: e.def.agent };
        const agentName = this.d.findAgent(agent);
        return {
          ...e.def,
          agentName,
          problems: [
            ...(agentName ? [] : [`There is no agent ${e.def.agent} in project ${e.def.project}.`]),
            ...e.def.deliver.filter((c) => !this.d.isDeliverable(c)).map((c) => `${c} is not a Telegram connection.`),
          ],
          nextRun: e.def.enabled ? (e.due?.toISOString() ?? null) : null,
          running: this.running.has(e.def.id),
          lastRun: lastRun ?? null,
          lastSkip: lastSkip && (!lastRun || lastSkip.at > lastRun.end) ? lastSkip : null,
        };
      }),
      errors: this.errors,
    };
  }

  runs(id: string) {
    return this.history.get(id) ?? [];
  }

  /** Create or update a schedule. */
  async save(input: unknown): Promise<Schedule> {
    const r = ScheduleSchema.safeParse(input);
    if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
    const def = r.data;
    if (!this.d.findAgent({ projectId: def.project, agentId: def.agent })) throw new HttpError(400, `There is no agent ${def.agent} in project ${def.project}.`);
    const bad = def.deliver.filter((c) => !this.d.isDeliverable(c));
    if (bad.length) throw new HttpError(400, `Results can only be delivered to Telegram connections; ${bad.join(', ')} is not one.`);
    const existing = this.entries.get(def.id);
    await fsp.mkdir(this.dir, { recursive: true });
    const target = existing?.file ?? path.join(this.dir, `${def.id}.yaml`);
    if (!existing && fs.existsSync(target)) throw new HttpError(409, `a schedule called ${def.id} already exists`);
    await fsp.writeFile(target, `# A Guildhall schedule. "every" is in this Mac's local time.\n${stringify(def)}`);
    this.reload();
    return def;
  }

  async remove(id: string) {
    const e = this.entries.get(id);
    if (!e) throw new HttpError(404, `no schedule ${id}`);
    await fsp.rm(e.file, { force: true });
    this.reload();
  }

  /** Run a schedule now, whether or not it is enabled. Resolves when the run is done. */
  runNow(id: string): Promise<RunRecord> {
    const e = this.entries.get(id);
    if (!e) throw new HttpError(404, `no schedule ${id}`);
    if (this.running.has(id)) throw new HttpError(409, `${e.def.name} is already running`);
    return this.run(e.def, 'manual');
  }
}
