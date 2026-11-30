import { describe, expect, it } from 'vitest';
import { expand, parseRule } from './recurrence';

const d = (y: number, m: number, day: number, h = 9, min = 0) => new Date(y, m - 1, day, h, min);
const starts = (xs: { start: Date }[]) => xs.map((x) => `${x.start.getMonth() + 1}/${x.start.getDate()} ${x.start.getHours()}:${String(x.start.getMinutes()).padStart(2, '0')}`);

describe('recurring events', () => {
  it('parses common rules and refuses ones it cannot expand', () => {
    expect(parseRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE')).toEqual({ freq: 'WEEKLY', interval: 2, byDay: [1, 3] });
    expect(parseRule('RRULE:FREQ=DAILY;COUNT=3')).toEqual({ freq: 'DAILY', interval: 1, count: 3 });
    expect(parseRule('FREQ=MONTHLY;BYDAY=2TU')).toBeNull();
    expect(parseRule('FREQ=MONTHLY;BYSETPOS=-1;BYDAY=FR')).toBeNull();
    expect(parseRule('FREQ=HOURLY')).toBeNull();
  });

  it('expands a weekly meeting that started long ago into this week only', () => {
    const rule = parseRule('FREQ=WEEKLY;BYDAY=TU,TH')!;
    const out = expand(d(2024, 1, 2), d(2024, 1, 2, 10), rule, d(2026, 12, 1, 0), d(2026, 12, 8, 0));
    expect(starts(out)).toEqual(['12/1 9:00', '12/3 9:00']);
    expect(out[0].end.getHours()).toBe(10);
  });

  it('honours interval, count, until and deleted occurrences', () => {
    const from = d(2026, 1, 1, 0);
    const to = d(2026, 2, 1, 0);
    expect(starts(expand(d(2026, 1, 5), d(2026, 1, 5, 10), parseRule('FREQ=DAILY;INTERVAL=3;COUNT=3')!, from, to))).toEqual(['1/5 9:00', '1/8 9:00', '1/11 9:00']);
    expect(starts(expand(d(2026, 1, 5), d(2026, 1, 5, 10), parseRule('FREQ=WEEKLY;UNTIL=20260119T235959')!, from, to))).toEqual(['1/5 9:00', '1/12 9:00', '1/19 9:00']);
    expect(starts(expand(d(2026, 1, 5), d(2026, 1, 5, 10), parseRule('FREQ=WEEKLY;COUNT=3')!, from, to, [d(2026, 1, 12)]))).toEqual(['1/5 9:00', '1/19 9:00']);
  });

  it('skips months without the day and keeps local time', () => {
    const out = expand(d(2026, 1, 31), d(2026, 1, 31, 10), parseRule('FREQ=MONTHLY')!, d(2026, 1, 1, 0), d(2026, 5, 1, 0));
    expect(starts(out)).toEqual(['1/31 9:00', '3/31 9:00']);
  });

  it('includes an occurrence that started before the range but is still going', () => {
    const out = expand(d(2026, 1, 1, 23), d(2026, 1, 2, 1), parseRule('FREQ=DAILY')!, d(2026, 1, 5, 0), d(2026, 1, 5, 12));
    expect(starts(out)).toEqual(['1/4 23:00']);
  });
});
