import { PROVIDERS, ProviderId } from '../../src/core/providers';

/**
 * The executable for a provider. GUILDHALL_BIN_<ID> (e.g. GUILDHALL_BIN_CLAUDE_CODE)
 * overrides it, which lets you test the whole flow with a fake CLI.
 */
export function binFor(id: ProviderId): string {
  return process.env[`GUILDHALL_BIN_${id.toUpperCase().replace(/-/g, '_')}`] ?? PROVIDERS[id].bin;
}
