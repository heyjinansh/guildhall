/**
 * Recognises "you're out of usage" messages from provider CLIs and works out
 * when usage comes back.
 *
 * The exact wording differs by tool and changes over time, so these patterns
 * are deliberately broad. Verify them against real CLI output and add cases
 * to limits.test.ts when a tool's message isn't caught.
 */

const LIMIT_PATTERNS = [
  /usage limit/i,
  /rate[- ]limit/i,
  /limit (?:has been |was )?reached/i,
  /(?:hit|reached|exceeded) (?:your|the) (?:\w+ )?(?:limit|quota)/i,
  /quota (?:exceeded|exhausted)/i,
  /out of (?:usage|credits|requests|messages)/i,
  /too many requests/i,
  /\b429\b/,
];

/** Messages that mean the tool can't be used right now for reasons other than usage. */
const UNAVAILABLE_PATTERNS = [
  /not (?:logged|signed) in/i,
  /please (?:log|sign) ?in/i,
  /run [`'"]?\/?login/i,
  /\bunauthori[sz]ed\b/i,
  /\b401\b/,
  /(?:authentication|auth) (?:failed|required|error)/i,
  /not authenticated/i,
  /invalid (?:api[- ]?key|credentials|token)/i,
];

/**
 * Only the tail of a failure is checked: CLIs put their error last, and the
 * earlier output can be the model's own text, which may mention limits or
 * authentication without meaning it.
 */
const tailOf = (text: string) => text.slice(-600);

export const isLimitMessage = (text: string) => LIMIT_PATTERNS.some((r) => r.test(tailOf(text)));
export const isUnavailableMessage = (text: string) => UNAVAILABLE_PATTERNS.some((r) => r.test(tailOf(text)));

/**
 * Parse when usage resets, relative to `now` (ms). Understands
 * "in 2 hours", "in 45 minutes", "in 1h 30m" and "at 3pm" / "at 15:30".
 * Returns undefined when no time is given.
 */
export function parseResetTime(text: string, now: number): number | undefined {
  const rel = text.match(/(?:in|after)\s+((?:\d+\s*(?:h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\s*(?:and\s*)?)+)/i);
  if (rel) {
    let ms = 0;
    for (const [, n, unit] of rel[1].matchAll(/(\d+)\s*(h|m|s)/gi)) {
      const k = unit.toLowerCase() === 'h' ? 3_600_000 : unit.toLowerCase() === 'm' ? 60_000 : 1000;
      ms += Number(n) * k;
    }
    if (ms > 0) return now + ms;
  }
  const clock = text.match(/(?:at|until)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (clock) {
    let h = Number(clock[1]);
    const m = Number(clock[2] ?? 0);
    const ap = clock[3]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || m > 59) return undefined;
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return undefined;
}
