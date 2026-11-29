import { describe, expect, it } from 'vitest';
import { decideTick, MISSED_GRACE_MS, nextRun, parseEvery, ScheduleSchema, toCron } from '../schedules';

// All dates are local time, like the scheduler. Sat 2026-11-28 … Mon 2026-11-30.
const at = (d: number, h: number, m = 0, mo = 11) => new Date(2026, mo - 1, d, h, m);
const next = (every: string, after: Date) => nextRun(parseEvery(every), after);

describe('every phrases', () => {
  it.each([
    ['weekdays 7:30', '30 7 * * 1-5'],
    ['Weekdays at 7:30am', '30 7 * * 1-5'],
    ['daily 18:00', '0 18 * * *'],
    ['every day 6 pm', '0 18 * * *'],
    ['7:30 weekdays', '30 7 * * 1-5'],
    ['mondays 9:00', '0 9 * * 1'],
    ['mon, thu 8:15', '15 8 * * 1,4'],
    ['tuesday and friday 12pm', '0 12 * * 2,5'],
    ['weekends 10am', '0 10 * * 0,6'],
    ['hourly', '0 * * * *'],
    ['every 2h', '0 */2 * * *'],
    ['every 30 minutes', '*/30 * * * *'],
    ['0 7 * * 1-5', '0 7 * * 1-5'],
  ])('%s → %s', (every, cron) => expect(toCron(every)).toBe(cron));

  it.each(['', 'sometimes', 'daily 25:00', 'every 7m', 'every 5h', 'blursdays 9:00', '0 7 * *', '61 * * * *'])('rejects %j', (every) =>
    expect(() => parseEvery(every)).toThrow(),
  );

  it('validates `every` in the schema with a readable message', () => {
    const r = ScheduleSchema.safeParse({ id: 'brief', name: 'Brief', project: 'inbox', agent: 'generalist', prompt: 'x', every: 'whenever' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toMatch(/weekdays 7:30/);
    const ok = ScheduleSchema.parse({ id: 'brief', name: 'Brief', project: 'inbox', agent: 'generalist', prompt: 'x', every: 'weekdays 7:30' });
    expect(ok).toMatchObject({ enabled: true, deliver: [] });
  });
});

describe('nextRun', () => {
  it('skips the weekend for weekdays', () => {
    expect(next('weekdays 7:30', at(27, 8))).toEqual(at(30, 7, 30)); // Fri after 7:30 → Mon
    expect(next('weekdays 7:30', at(30, 7, 29))).toEqual(at(30, 7, 30));
  });

  it('is strictly after the given time', () => {
    expect(next('daily 18:00', at(28, 18))).toEqual(at(29, 18));
    expect(next('daily 18:00', at(28, 17, 59, 11))).toEqual(at(28, 18));
  });

  it('handles intervals and specific days', () => {
    expect(next('every 2h', at(28, 13, 5))).toEqual(at(28, 14));
    expect(next('every 30m', at(28, 23, 45))).toEqual(at(29, 0));
    expect(next('mondays 9:00', at(28, 10))).toEqual(at(30, 9));
  });

  it('crosses months and years', () => {
    expect(next('0 9 1 * *', at(28, 10))).toEqual(new Date(2026, 11, 1, 9));
    expect(next('daily 8:00', new Date(2026, 11, 31, 9))).toEqual(new Date(2027, 0, 1, 8));
  });

  it('ORs day-of-month and day-of-week like cron', () => {
    // The 1st, or any Monday.
    expect(next('0 9 1 * 1', at(28, 10))).toEqual(at(30, 9));
  });

  it('returns null for a date that never comes', () => {
    expect(next('0 9 31 2 *', at(28, 10))).toBeNull();
  });
});

describe('missed runs', () => {
  const spec = parseEvery('weekdays 7:30');

  it('waits until a run is due', () => {
    expect(decideTick(spec, at(30, 7, 30), at(30, 7, 29))).toEqual({ action: 'wait' });
  });

  it('runs a due run that is only a little late', () => {
    expect(decideTick(spec, at(30, 7, 30), at(30, 7, 30, 11))).toEqual({ action: 'run', scheduledFor: at(30, 7, 30), next: at(1, 7, 30, 12) });
    expect(decideTick(spec, at(30, 7, 30), new Date(at(30, 7, 30).getTime() + MISSED_GRACE_MS)).action).toBe('run');
  });

  it('skips a run that is too late, e.g. the Mac was asleep', () => {
    expect(decideTick(spec, at(30, 7, 30), at(30, 9))).toEqual({ action: 'skip', missed: [at(30, 7, 30)], next: at(1, 7, 30, 12) });
  });

  it('skips every run missed while off instead of firing them all at once', () => {
    // Off from Thursday's run until Monday 9:00: Thu, Fri and Mon were missed.
    const d = decideTick(spec, at(26, 7, 30), at(30, 9));
    expect(d).toEqual({ action: 'skip', missed: [at(26, 7, 30), at(27, 7, 30), at(30, 7, 30)], next: at(1, 7, 30, 12) });
  });

  it('skips old runs but keeps the latest one when it is still on time', () => {
    const d = decideTick(spec, at(27, 7, 30), at(30, 7, 32));
    expect(d).toEqual({ action: 'skip', missed: [at(27, 7, 30)], next: at(30, 7, 30) });
    // The scheduler then asks again straight away and runs Monday's.
    expect(decideTick(spec, at(30, 7, 30), at(30, 7, 32)).action).toBe('run');
  });
});
