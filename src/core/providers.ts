/**
 * AI providers Guildhall can drive. Each one is an official CLI the user
 * installs and signs into themselves; Guildhall never handles credentials.
 * Shared by the browser and the local conductor (no Node imports here).
 */
import { z } from 'zod';

export const PROVIDER_IDS = ['claude-code', 'codex', 'cursor', 'gemini'] as const;
export const ProviderId = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof ProviderId>;

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  /** Which subscription the CLI signs into. */
  plan: string;
  bin: string;
  install: string;
  signIn: string;
  docs: string;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  'claude-code': {
    id: 'claude-code',
    name: 'Claude Code',
    plan: 'Claude Pro / Max',
    bin: 'claude',
    install: 'npm install -g @anthropic-ai/claude-code',
    signIn: 'Run `claude` and sign in with your Claude account',
    docs: 'https://code.claude.com/docs',
  },
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    plan: 'ChatGPT Plus / Pro',
    bin: 'codex',
    install: 'npm install -g @openai/codex',
    signIn: 'Run `codex` and choose “Sign in with ChatGPT”',
    docs: 'https://github.com/openai/codex',
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor CLI',
    plan: 'Cursor',
    bin: 'cursor-agent',
    install: 'curl https://cursor.com/install -fsS | bash',
    signIn: 'Run `cursor-agent` and sign in with your Cursor account',
    docs: 'https://cursor.com/cli',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini CLI',
    plan: 'Google account / Gemini',
    bin: 'gemini',
    install: 'npm install -g @google/gemini-cli',
    signIn: 'Run `gemini` and sign in with Google',
    docs: 'https://github.com/google-gemini/gemini-cli',
  },
};

/** What the conductor found on this machine. */
export interface ProviderStatus {
  id: ProviderId;
  installed: boolean;
  version?: string;
}

/** User preferences, stored locally in .guildhall/providers.yaml (never committed). */
export const ProviderPrefsSchema = z.object({
  /** Preference order: work goes to the first available provider. */
  order: z.array(ProviderId).default([...PROVIDER_IDS]),
  /** Providers the user has switched off. */
  disabled: z.array(ProviderId).default([]),
  /** Per-specialist order overrides, keyed by specialist id. */
  overrides: z.record(z.array(ProviderId)).default({}),
});
export type ProviderPrefs = z.infer<typeof ProviderPrefsSchema>;

/** Normalise an order: drop duplicates, append any providers that are missing. */
export function normaliseOrder(order: ProviderId[]): ProviderId[] {
  const seen = new Set<ProviderId>();
  const out: ProviderId[] = [];
  for (const id of [...order, ...PROVIDER_IDS]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}
