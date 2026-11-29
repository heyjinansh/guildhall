/** Usage ledger: which provider ran what, and which are exhausted until when. */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProviderId } from '../../src/core/providers';

export interface ProviderUsage {
  runs: number;
  limitHits: number;
  failures: number;
  lastUsedAt?: number;
  /** While now < exhaustedUntil, the router skips this provider. */
  exhaustedUntil?: number;
  lastLimitMessage?: string;
  /** The tool's message from its most recent failure of any kind. */
  lastError?: { at: number; outcome: 'limited' | 'unavailable' | 'error'; message: string };
}

export interface RunRecord {
  at: number;
  provider: ProviderId;
  outcome: 'ok' | 'limited' | 'unavailable' | 'error';
  projectId?: string;
  agentId?: string;
  ms?: number;
}

export interface LedgerData {
  providers: Partial<Record<ProviderId, ProviderUsage>>;
  recent: RunRecord[];
}

const MAX_RECENT = 200;

export class Ledger {
  private data: LedgerData = { providers: {}, recent: [] };

  constructor(private file?: string) {}

  static async open(root: string) {
    const l = new Ledger(path.join(root, '.guildhall', 'usage.json'));
    try {
      l.data = JSON.parse(await fs.readFile(l.file!, 'utf8'));
    } catch {
      /* first run */
    }
    return l;
  }

  get(id: ProviderId): ProviderUsage {
    return (this.data.providers[id] ??= { runs: 0, limitHits: 0, failures: 0 });
  }

  snapshot(): LedgerData {
    return structuredClone(this.data);
  }

  isExhausted(id: ProviderId, now: number) {
    const u = this.data.providers[id];
    return !!u?.exhaustedUntil && now < u.exhaustedUntil;
  }

  record(r: RunRecord, extra: { exhaustedUntil?: number; message?: string } = {}) {
    const u = this.get(r.provider);
    u.lastUsedAt = r.at;
    if (r.outcome === 'ok') {
      u.runs++;
      u.exhaustedUntil = undefined;
    } else if (r.outcome === 'limited') {
      u.limitHits++;
      u.exhaustedUntil = extra.exhaustedUntil;
      u.lastLimitMessage = extra.message?.slice(0, 300);
    } else if (r.outcome === 'error') {
      u.failures++;
    }
    if (r.outcome !== 'ok' && extra.message) u.lastError = { at: r.at, outcome: r.outcome, message: extra.message.slice(-500) };
    this.data.recent = [r, ...this.data.recent].slice(0, MAX_RECENT);
    void this.save();
  }

  /** Manually clear an exhausted flag (e.g. the user upgraded their plan). */
  reset(id: ProviderId) {
    this.get(id).exhaustedUntil = undefined;
    void this.save();
  }

  private async save() {
    if (!this.file) return;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(this.data, null, 2));
  }
}
