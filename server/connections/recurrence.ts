/**
 * Calendar.app's scripting interface returns a repeating event once, at its
 * first occurrence, with its repeat rule (an iCalendar RRULE). This expands the
 * common rules into the occurrences that fall in a date range, in local time
 * (so a 9:00 weekly meeting stays at 9:00 across daylight-saving changes).
 *
 * Supported: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY with INTERVAL, COUNT, UNTIL, and
 * BYDAY for weekly rules. Anything else is reported as unsupported so the
 * caller can say so rather than silently miss meetings.
 */

export interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  until?: Date;
  /** 0 = Sunday … 6 = Saturday (weekly rules only). */
  byDay?: number[];
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Parse an RRULE; null when it uses parts we don't expand. */
export function parseRule(rrule: string): Rule | null {
  const parts = Object.fromEntries(
    rrule
      .replace(/^RRULE:/i, '')
      .split(';')
      .filter(Boolean)
      .map((p) => {
        const [k, v = ''] = p.split('=');
        return [k.toUpperCase(), v.toUpperCase()];
      }),
  );
  const freq = parts.FREQ;
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
  const known = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST']);
  if (Object.keys(parts).some((k) => !known.has(k))) return null;
  const rule: Rule = { freq: freq as Rule['freq'], interval: Math.max(1, Number(parts.INTERVAL) || 1) };
  if (parts.COUNT) rule.count = Number(parts.COUNT);
  if (parts.UNTIL) {
    const m = parts.UNTIL.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
    if (!m) return null;
    const [, y, mo, d, h = '23', mi = '59', s = '59', z] = m;
    rule.until = z ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)) : new Date(+y, +mo - 1, +d, +h, +mi, +s);
  }
  if (parts.BYDAY) {
    if (freq !== 'WEEKLY') return null;
    const days = parts.BYDAY.split(',').map((d: string) => DAYS.indexOf(d));
    if (days.some((d: number) => d < 0)) return null; // e.g. "2TU": not a plain weekday
    rule.byDay = days;
  }
  return rule;
}

const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

/** Same local time and day of month, `n` months later; null if that month has no such day. */
const addMonths = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(1);
  x.setMonth(x.getMonth() + n);
  const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  if (d.getDate() > last) return null;
  x.setDate(d.getDate());
  return x;
};

/** Occurrence start times, in order, from the first one on. */
function* occurrences(start: Date, rule: Rule): Generator<Date> {
  if (rule.freq === 'WEEKLY' && rule.byDay?.length) {
    const days = [...rule.byDay].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); // Monday-first weeks
    const weekStart = addDays(start, -((start.getDay() + 6) % 7));
    for (let w = 0; ; w += rule.interval) {
      for (const day of days) {
        const occ = addDays(weekStart, w * 7 + ((day + 6) % 7));
        if (occ >= start) yield occ;
      }
    }
  }
  for (let i = 0; ; i += rule.interval) {
    if (rule.freq === 'DAILY') yield addDays(start, i);
    else if (rule.freq === 'WEEKLY') yield addDays(start, i * 7);
    else {
      const occ = addMonths(start, rule.freq === 'MONTHLY' ? i : i * 12);
      if (occ) yield occ;
    }
  }
}

export interface Occurrence {
  start: Date;
  end: Date;
}

/**
 * Occurrences overlapping [from, to). `excluded` are deleted occurrences (their
 * start times). Stops after `max` results or a safety bound on iterations.
 */
export function expand(start: Date, end: Date, rule: Rule, from: Date, to: Date, excluded: Date[] = [], max = 500): Occurrence[] {
  const length = end.getTime() - start.getTime();
  const skip = new Set(excluded.map((d) => Math.round(d.getTime() / 60_000)));
  const out: Occurrence[] = [];
  let n = 0;
  let steps = 0;
  for (const occ of occurrences(start, rule)) {
    if (++steps > 100_000 || occ >= to || (rule.until && occ > rule.until)) break;
    n++;
    if (rule.count && n > rule.count) break;
    const occEnd = new Date(occ.getTime() + length);
    if (occEnd > from && !skip.has(Math.round(occ.getTime() / 60_000))) out.push({ start: occ, end: occEnd });
    if (out.length >= max) break;
  }
  return out;
}
