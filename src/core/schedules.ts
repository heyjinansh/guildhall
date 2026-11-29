/**
 * Schedules: recurring tasks an agent runs on its own, e.g. "every weekday at
 * 7:30, summarise what in my inboxes needs me". One YAML file per schedule in
 * workforce/schedules/.
 *
 * `every` accepts plain phrases or a 5-field cron line, always in the Mac's
 * local time:
 *
 *   daily 18:00 · weekdays 7:30 · weekends 10am · mondays 9:00 · mon,thu 8:15
 *   hourly · every 2h · every 30m · 0 7 * * 1-5
 *
 * Pure: no Node or React, so the UI and the conductor share it.
 */
import { z } from 'zod';

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids must be lowercase kebab-case');

/** A parsed `every`: the sets of minutes, hours, days etc. a run may fall on (cron semantics). */
export interface ScheduleSpec {
  minutes: number[];
  hours: number[];
  /** Day of month 1-31. */
  days: number[];
  /** Month 1-12. */
  months: number[];
  /** Day of week 0-6, Sunday = 0. */
  weekdays: number[];
  /** Whether day-of-month / day-of-week were restricted (cron ORs them when both are). */
  daysRestricted: boolean;
  weekdaysRestricted: boolean;
}

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const range = (a: number, b: number, step = 1) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);

/** Parse a cron field like `*`, `5`, `1-5`, `*\/15`, `1,3,5`, `mon-fri`. */
function cronField(field: string, min: number, max: number, names?: string[]): number[] {
  const out = new Set<number>();
  const value = (s: string) => {
    const i = names?.indexOf(s.slice(0, 3).toLowerCase()) ?? -1;
    const n = i >= 0 ? i : /^\d+$/.test(s) ? Number(s) : NaN;
    if (Number.isNaN(n)) throw new Error(`"${s}" is not a number`);
    return n;
  };
  for (const part of field.split(',')) {
    const [base, stepStr] = part.split('/');
    const step = stepStr === undefined ? 1 : Number(stepStr);
    if (!Number.isInteger(step) || step < 1) throw new Error(`bad step in "${part}"`);
    let a: number, b: number;
    if (base === '*') [a, b] = [min, max];
    else if (base.includes('-')) [a, b] = base.split('-').map(value) as [number, number];
    else {
      a = value(base);
      b = stepStr === undefined ? a : max;
    }
    if (a < min || b > max || a > b) throw new Error(`"${part}" is out of range ${min}-${max}`);
    for (const n of range(a, b, step)) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

function fromCron(line: string): ScheduleSpec {
  const f = line.trim().split(/\s+/);
  if (f.length !== 5) throw new Error('a cron line needs 5 fields: minute hour day month weekday');
  const weekdays = [...new Set(cronField(f[4], 0, 7, DAY_NAMES).map((d) => d % 7))].sort((x, y) => x - y);
  return {
    minutes: cronField(f[0], 0, 59),
    hours: cronField(f[1], 0, 23),
    days: cronField(f[2], 1, 31),
    months: cronField(f[3], 1, 12),
    weekdays,
    daysRestricted: f[2] !== '*',
    weekdaysRestricted: f[4] !== '*',
  };
}

/** "7:30", "07:30", "7am", "6:15 pm", "18:00" → [hour, minute]. */
function parseTime(s: string): [number, number] | null {
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  return h <= 23 && min <= 59 ? [h, min] : null;
}

const DAY_WORDS: Record<string, string> = {
  daily: '*',
  'every day': '*',
  everyday: '*',
  weekdays: '1-5',
  weekday: '1-5',
  'every weekday': '1-5',
  weekends: '0,6',
  weekend: '0,6',
};

const FULL_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** One day name, short or long, singular or plural: "mon", "tues", "monday", "mondays". */
function dayIndex(word: string): number | null {
  const w = word.replace(/s$/, '');
  if (w.length < 3) return null;
  const i = FULL_DAYS.findIndex((d) => d.startsWith(w));
  return i >= 0 ? i : null;
}

/** Turn an `every` phrase into a cron line. Throws with a readable message if it can't. */
export function toCron(every: string): string {
  const s = every.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) throw new Error('say when it should run, e.g. "weekdays 7:30"');
  if (/^[\d*,/\-a-z]+( [\d*,/\-a-z]+){4}$/.test(s) && /^[\d*]/.test(s)) return s;
  if (s === 'hourly' || s === 'every hour') return '0 * * * *';
  const iv = s.match(/^every (\d+) ?(m|min|mins|minutes?|h|hr|hrs|hours?)$/);
  if (iv) {
    const n = Number(iv[1]);
    if (iv[2].startsWith('m')) {
      if (n < 1 || 60 % n) throw new Error('use a number of minutes that divides an hour: 5, 10, 15, 20, 30');
      return n === 60 ? '0 * * * *' : `*/${n} * * * *`;
    }
    if (n < 1 || 24 % n) throw new Error('use a number of hours that divides a day: 1, 2, 3, 4, 6, 8, 12');
    return n === 1 ? '0 * * * *' : `0 */${n} * * *`;
  }
  // "<days> [at] <time>" or "<time> <days>"
  const m = s.match(/^(.+?)(?: at)? (\d{1,2}(?::\d{2})? ?(?:am|pm)?)$/) ?? null;
  const m2 = !m ? s.match(/^(\d{1,2}(?::\d{2})? ?(?:am|pm)?) (?:on |every )?(.+)$/) : null;
  const [daysPart, timePart] = m ? [m[1], m[2]] : m2 ? [m2[2], m2[1]] : [null, null];
  if (daysPart && timePart) {
    const t = parseTime(timePart.replace(' ', ''));
    if (!t) throw new Error(`"${timePart}" is not a time; use e.g. 7:30, 18:00 or 6pm`);
    let dow = DAY_WORDS[daysPart.replace(/^on /, '')];
    if (!dow) {
      const parts = daysPart.replace(/^(on|every) /, '').split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);
      const idx = parts.map(dayIndex);
      if (!parts.length || idx.some((i) => i === null)) throw new Error(`"${daysPart}" is not a day; use daily, weekdays, weekends or day names like mondays`);
      dow = [...new Set(idx as number[])].sort((a, b) => a - b).join(',');
    }
    return `${t[1]} ${t[0]} * * ${dow}`;
  }
  throw new Error(`can't read "${every}"; try "weekdays 7:30", "daily 18:00", "every 2h", "mondays 9:00" or a cron line`);
}

/** Parse an `every` phrase or cron line. Throws with a readable message if it can't. */
export function parseEvery(every: string): ScheduleSpec {
  return fromCron(toCron(every));
}

function dayMatches(spec: ScheduleSpec, d: Date) {
  if (!spec.months.includes(d.getMonth() + 1)) return false;
  const dom = spec.days.includes(d.getDate());
  const dow = spec.weekdays.includes(d.getDay());
  if (spec.daysRestricted && spec.weekdaysRestricted) return dom || dow;
  return dom && dow;
}

/** The first time strictly after `after` that the schedule falls on (local time), or null if never (within ~5 years). */
export function nextRun(spec: ScheduleSpec, after: Date): Date | null {
  // Start at the next whole minute.
  const t = new Date(after.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  const limit = after.getTime() + 5 * 366 * 86_400_000;
  while (t.getTime() <= limit) {
    if (!dayMatches(spec, t)) {
      t.setDate(t.getDate() + 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!spec.hours.includes(t.getHours())) {
      const h = spec.hours.find((x) => x > t.getHours());
      if (h === undefined) {
        t.setDate(t.getDate() + 1);
        t.setHours(0, 0, 0, 0);
      } else t.setHours(h, 0, 0, 0);
      continue;
    }
    const min = spec.minutes.find((x) => x >= t.getMinutes());
    if (min === undefined) {
      t.setHours(t.getHours() + 1, 0, 0, 0);
      continue;
    }
    t.setMinutes(min);
    // A DST jump can move the hour; re-check rather than trust it.
    if (spec.hours.includes(t.getHours()) && dayMatches(spec, t) && t.getTime() > after.getTime()) return t;
    t.setMinutes(t.getMinutes() + 1);
  }
  return null;
}

/** How late a run may start before it counts as missed (e.g. the Mac was asleep or off). */
export const MISSED_GRACE_MS = 10 * 60_000;

export type TickDecision =
  | { action: 'wait' }
  | { action: 'run'; scheduledFor: Date; next: Date | null }
  | { action: 'skip'; missed: Date[]; next: Date | null };

/**
 * What to do on a scheduler tick. A run that is due and at most `graceMs` late
 * runs; runs later than that were missed (the Mac was asleep or Guildhall was
 * off) and are skipped, not fired all at once. Either way `next` is the next
 * time strictly after now.
 */
export function decideTick(spec: ScheduleSpec, due: Date | null, now: Date, graceMs = MISSED_GRACE_MS): TickDecision {
  if (!due || due.getTime() > now.getTime()) return { action: 'wait' };
  // Collect every slot up to now; the last one may still be on time.
  const slots: Date[] = [due];
  for (let n = nextRun(spec, due); n && n.getTime() <= now.getTime() && slots.length < 1000; n = nextRun(spec, n)) slots.push(n);
  const next = nextRun(spec, now);
  const last = slots[slots.length - 1];
  if (now.getTime() - last.getTime() <= graceMs) {
    return slots.length === 1 ? { action: 'run', scheduledFor: last, next } : { action: 'skip', missed: slots.slice(0, -1), next: last };
  }
  return { action: 'skip', missed: slots, next };
}

export const ScheduleSchema = z.object({
  id: Id,
  name: z.string().min(1),
  /** Which agent runs it. */
  project: Id,
  agent: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/, 'agent ids are lowercase'),
  /** What to ask the agent each time. */
  prompt: z.string().min(1),
  /** When: "weekdays 7:30", "daily 18:00", "every 2h", "mondays 9:00" or a cron line (local time). */
  every: z.string().superRefine((v, ctx) => {
    try {
      parseEvery(v);
    } catch (e) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: (e as Error).message });
    }
  }),
  enabled: z.boolean().default(true),
  /** Telegram connection ids: the result is sent to each bot's paired users. */
  deliver: z.array(Id).default([]),
});
export type Schedule = z.infer<typeof ScheduleSchema>;
