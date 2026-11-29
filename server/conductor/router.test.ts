import { describe, expect, it } from 'vitest';
import { ProviderPrefsSchema } from '../../src/core/providers';
import { Ledger } from './ledger';
import { isLimitMessage, parseResetTime } from './limits';
import { AdapterResult, DEFAULT_COOLDOWN_MS, explainAttempts, ProviderAdapter, Router, RouterEvent } from './router';
import type { ProviderId } from '../../src/core/providers';

/** A fake provider that replays scripted results, so failover is testable without spending quota. */
const fake = (id: ProviderId, results: AdapterResult[]): ProviderAdapter & { calls: number } => {
  const a = {
    id,
    calls: 0,
    async run() {
      return results[Math.min(a.calls++, results.length - 1)];
    },
  };
  return a;
};
const ok = (output = 'done'): AdapterResult => ({ kind: 'ok', output });
const fail = (message: string): AdapterResult => ({ kind: 'failed', message });

const T0 = new Date('2026-11-29T10:00:00').getTime();

function setup(adapters: ProviderAdapter[], prefs: object = {}) {
  let now = T0;
  const ledger = new Ledger();
  const router = new Router(
    Object.fromEntries(adapters.map((a) => [a.id, a])),
    ledger,
    () => ProviderPrefsSchema.parse(prefs),
    () => now,
  );
  return { router, ledger, advance: (ms: number) => (now += ms) };
}

describe('limit detection', () => {
  it.each([
    'Claude usage limit reached. Your limit will reset at 3pm.',
    "You've hit your usage limit. Try again in 2 hours.",
    'Error: 429 Too Many Requests',
    'Rate limit exceeded, retry after 30 seconds',
    'You are out of credits for this billing period',
  ])('recognises %j', (msg) => expect(isLimitMessage(msg)).toBe(true));

  it('ignores ordinary failures', () => {
    expect(isLimitMessage('TypeError: cannot read properties of undefined')).toBe(false);
  });

  it('parses relative and clock reset times', () => {
    expect(parseResetTime('try again in 2 hours', T0)).toBe(T0 + 2 * 3_600_000);
    expect(parseResetTime('resets in 1h 30m', T0)).toBe(T0 + 90 * 60_000);
    expect(parseResetTime('retry after 45 minutes', T0)).toBe(T0 + 45 * 60_000);
    expect(new Date(parseResetTime('will reset at 3pm', T0)!).getHours()).toBe(15);
    // 9am has already passed at 10:00, so it means tomorrow
    expect(parseResetTime('resets at 9am', T0)! - T0).toBe(23 * 3_600_000);
    expect(parseResetTime('no time here', T0)).toBeUndefined();
  });
});

describe('router', () => {
  it('uses the first provider in preference order', async () => {
    const claude = fake('claude-code', [ok()]);
    const codex = fake('codex', [ok()]);
    const { router } = setup([claude, codex], { order: ['claude-code', 'codex'] });
    const r = await router.route({ prompt: 'x' });
    expect(r).toMatchObject({ status: 'ok', provider: 'claude-code' });
    expect(codex.calls).toBe(0);
  });

  it('fails over when a provider runs out, and skips it until it resets', async () => {
    const claude = fake('claude-code', [fail('Usage limit reached. Try again in 2 hours.'), ok('claude again')]);
    const codex = fake('codex', [ok('from codex')]);
    const { router, ledger, advance } = setup([claude, codex], { order: ['claude-code', 'codex'] });
    const events: RouterEvent['type'][] = [];

    expect(await router.route({ prompt: 'a' }, (e) => events.push(e.type))).toMatchObject({
      status: 'ok',
      provider: 'codex',
      output: 'from codex',
      tried: ['claude-code', 'codex'],
    });
    expect(events).toEqual(['attempt', 'limited', 'attempt']);
    expect(ledger.get('claude-code').exhaustedUntil).toBe(T0 + 2 * 3_600_000);

    // Within the window, Claude isn't even tried.
    advance(60 * 60_000);
    expect(await router.route({ prompt: 'b' })).toMatchObject({ provider: 'codex', tried: ['codex'] });
    expect(claude.calls).toBe(1);

    // After the reset, work goes back to the first choice.
    advance(61 * 60_000);
    expect(await router.route({ prompt: 'c' })).toMatchObject({ provider: 'claude-code', output: 'claude again' });
    expect(ledger.get('claude-code').exhaustedUntil).toBeUndefined();
  });

  it('applies a default cooldown when no reset time is given', async () => {
    const { router, ledger } = setup([fake('claude-code', [fail('429 Too Many Requests')]), fake('codex', [ok()])]);
    await router.route({ prompt: 'x' });
    expect(ledger.get('claude-code').exhaustedUntil).toBe(T0 + DEFAULT_COOLDOWN_MS);
  });

  it('skips providers that are signed out without marking them exhausted', async () => {
    const { router, ledger } = setup([fake('claude-code', [fail('Error: not logged in. Please run /login')]), fake('codex', [ok()])]);
    expect(await router.route({ prompt: 'x' })).toMatchObject({ provider: 'codex' });
    expect(ledger.get('claude-code').exhaustedUntil).toBeUndefined();
  });

  it('does not fail over on a genuine task error', async () => {
    const codex = fake('codex', [ok()]);
    const { router } = setup([fake('claude-code', [fail('SyntaxError in generated file')]), codex]);
    expect(await router.route({ prompt: 'x' })).toMatchObject({ status: 'error', provider: 'claude-code' });
    expect(codex.calls).toBe(0);
  });

  it('honours disabled providers and per-specialist overrides', async () => {
    const { router } = setup([fake('claude-code', [ok()]), fake('codex', [ok()]), fake('cursor', [ok()])], {
      order: ['claude-code', 'codex', 'cursor'],
      disabled: ['claude-code'],
      overrides: { drafter: ['cursor', 'codex'] },
    });
    expect(await router.plan({})).toEqual(['codex', 'cursor']);
    expect(await router.plan({ specialistId: 'drafter' })).toEqual(['cursor', 'codex']);
  });

  it('reports when every provider is exhausted, and when the first comes back', async () => {
    const { router } = setup(
      [fake('claude-code', [fail('usage limit, resets in 3 hours')]), fake('codex', [fail('usage limit, try again in 1 hour')])],
      { order: ['claude-code', 'codex'] },
    );
    expect(await router.route({ prompt: 'x' })).toMatchObject({ status: 'no-provider', tried: ['claude-code', 'codex'], nextAvailableAt: T0 + 3_600_000 });
  });
});

describe('failure explanations', () => {
  it('does not mistake an unrelated error that mentions authentication for a sign-in problem', async () => {
    const msg = 'Planning the OAuth authentication flow for the login page...\nError: ENOENT: no such file or directory, open config.json';
    const { router } = setup([fake('claude-code', [fail(msg)]), fake('codex', [ok()])]);
    expect(await router.route({ prompt: 'x' })).toMatchObject({ status: 'error', provider: 'claude-code' });
  });

  it('ignores limit words early in long output, but catches them at the end', async () => {
    const early = `The budget has a rate limit of $8k per month.\n${'x'.repeat(800)}\nError: exit code 2`;
    const { router } = setup([fake('claude-code', [fail(early)]), fake('codex', [ok()])]);
    expect((await router.route({ prompt: 'x' })).status).toBe('error');
  });

  it('records each attempt and explains them in plain language', async () => {
    const { router } = setup(
      [fake('claude-code', [fail('Error: Invalid API key · Please run /login')]), fake('codex', [fail('You have hit your usage limit. Try again in 2 hours.')])],
      { order: ['claude-code', 'codex'] },
    );
    const r = await router.route({ prompt: 'x' });
    expect(r.attempts.map((a) => a.outcome)).toEqual(['unavailable', 'limited']);
    const text = explainAttempts(r.attempts, { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini' });
    expect(text).toMatch(/Claude Code: couldn't be used \(it may not be signed in\)\. It said: "Error: Invalid API key/);
    expect(text).toMatch(/Codex: reported a usage limit/);
    // a second run explains that Codex was skipped, and how to undo it
    const r2 = await router.route({ prompt: 'y' });
    expect(explainAttempts(r2.attempts, { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini' })).toMatch(/Codex: skipped, marked out of usage[\s\S]*Reset/);
  });
});
