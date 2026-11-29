/**
 * Google sign-in, shared by every Google connection kind (Gmail, Drive…).
 *
 * You bring your own OAuth "Desktop app" client; each connection signs in to
 * one Google account with PKCE and a loopback redirect, and keeps its own
 * refresh token. Each kind asks Google only for the scopes it needs, and the
 * write scope only when writing is allowed, so a read-only token cannot change anything.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Connection } from '../../src/core/connections';
import { GOOGLE_CLIENT_SECRET, secretName, SecretStore } from './secrets';
import { ConnError, ConnStatus, DriverContext } from './types';

export type GoogleDef = Extract<Connection, { kind: 'gmail' | 'gdrive' }>;
export type GoogleKind = GoogleDef['kind'];

const GMAIL_READ = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_COMPOSE = 'https://www.googleapis.com/auth/gmail.compose';
const DRIVE_READ = 'https://www.googleapis.com/auth/drive.readonly';
/** Only files Guildhall itself creates; agents can't change anything else in the Drive. */
const DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file';

const canWrite = (def: GoogleDef) => def.permissions.write !== 'off';

/** The scopes a connection asks Google for, decided by its kind and write policy. */
export function scopesFor(def: GoogleDef): string[] {
  switch (def.kind) {
    case 'gmail':
      return [GMAIL_READ, ...(canWrite(def) ? [GMAIL_COMPOSE] : [])];
    case 'gdrive':
      return [DRIVE_READ, ...(canWrite(def) ? [DRIVE_FILE] : [])];
  }
}

/** The signed-in address, looked up with an API the connection's own scopes allow. */
async function accountFor(kind: GoogleKind, accessToken: string, fetchFn: typeof fetch): Promise<string> {
  const headers = { authorization: `Bearer ${accessToken}` };
  switch (kind) {
    case 'gmail': {
      const r = await fetchFn('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers });
      return ((await r.json()) as { emailAddress?: string }).emailAddress ?? 'unknown';
    }
    case 'gdrive': {
      const r = await fetchFn('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers });
      return ((await r.json()) as { user?: { emailAddress?: string } }).user?.emailAddress ?? 'unknown';
    }
  }
}

export const isGoogleKind = (kind: string): kind is GoogleKind => kind === 'gmail' || kind === 'gdrive';

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export async function readGoogleClient(secrets: SecretStore): Promise<GoogleClient | undefined> {
  const raw = await secrets.get(GOOGLE_CLIENT_SECRET);
  if (!raw) return undefined;
  try {
    const c = JSON.parse(raw);
    return c.clientId && c.clientSecret ? c : undefined;
  } catch {
    return undefined;
  }
}

/** Accepts the JSON file Google gives you ({"installed": {...}}) or a bare id and secret. */
export function parseGoogleClient(input: { json?: string; clientId?: string; clientSecret?: string }): GoogleClient {
  if (input.json?.trim()) {
    let j: Record<string, Record<string, string>>;
    try {
      j = JSON.parse(input.json);
    } catch {
      throw new ConnError('That is not valid JSON. Paste the whole file Google downloaded.');
    }
    const c = j.installed ?? j.web ?? (j as unknown as Record<string, string>);
    if (!c.client_id || !c.client_secret) throw new ConnError('The JSON has no client_id / client_secret.');
    return { clientId: c.client_id, clientSecret: c.client_secret };
  }
  if (!input.clientId?.trim() || !input.clientSecret?.trim()) throw new ConnError('Client ID and client secret are both needed.');
  return { clientId: input.clientId.trim(), clientSecret: input.clientSecret.trim() };
}

// ---------------------------------------------------------------- OAuth sign-in

interface Pending {
  connectionId: string;
  kind: GoogleKind;
  verifier: string;
  redirectUri: string;
  scopes: string[];
  expires: number;
}

/** Sign-in flows in progress, keyed by `state`. */
export class GoogleSignIn {
  private pending = new Map<string, Pending>();
  constructor(private secrets: SecretStore, private fetchFn: typeof fetch = fetch) {}

  async start(def: GoogleDef, redirectUri: string): Promise<string> {
    const client = await readGoogleClient(this.secrets);
    if (!client) throw new ConnError('Set up Google sign-in first (Connections → Google sign-in).');
    const state = randomBytes(16).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    const scopes = scopesFor(def);
    this.pending.set(state, { connectionId: def.id, kind: def.kind, verifier, redirectUri, scopes, expires: Date.now() + 10 * 60_000 });
    const q = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'false',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(def.account ? { login_hint: def.account } : {}),
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }

  /** Finish sign-in; stores the refresh token and returns the account's address. */
  async finish(state: string, code: string): Promise<{ connectionId: string; account: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.expires < Date.now()) throw new ConnError('This sign-in link expired. Start again from Connections.');
    const client = await readGoogleClient(this.secrets);
    if (!client) throw new ConnError('Google sign-in is not set up.');
    const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: p.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: p.verifier,
      }),
    });
    const tok = (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string; error_description?: string; error?: string };
    if (!res.ok || !tok.access_token) throw new ConnError(`Google refused the sign-in: ${tok.error_description ?? tok.error ?? res.status}`);
    if (!tok.refresh_token) throw new ConnError('Google did not return a refresh token. Remove Guildhall at myaccount.google.com/permissions and sign in again.');
    const missing = p.scopes.filter((s) => !(tok.scope ?? '').split(' ').includes(s));
    if (missing.length) throw new ConnError(`Some permissions were not granted (${missing.map((m) => m.split('/').pop()).join(', ')}). Sign in again and tick every box.`);
    const account = await accountFor(p.kind, tok.access_token, this.fetchFn);
    await this.secrets.set(secretName(p.connectionId, 'refresh-token'), tok.refresh_token);
    await this.secrets.set(secretName(p.connectionId, 'scopes'), p.scopes.join(' '));
    return { connectionId: p.connectionId, account };
  }
}

// ---------------------------------------------------------------- driver helpers

/** Access tokens for a signed-in connection, refreshed as they expire. */
export function googleTokens(ctx: DriverContext<GoogleDef>): () => Promise<string> {
  const { def } = ctx;
  let access: { token: string; until: number } | undefined;
  return async () => {
    if (access && access.until > Date.now() + 30_000) return access.token;
    const refresh = await ctx.secret('refresh-token');
    if (!refresh) throw new ConnError(`${def.name} is not signed in yet. The user needs to press "Sign in with Google" in Connections.`);
    const client = await readGoogleClient(ctx.secrets);
    if (!client) throw new ConnError('Google sign-in is not set up in Guildhall.');
    const res = await ctx.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: refresh, client_id: client.clientId, client_secret: client.clientSecret, grant_type: 'refresh_token' }),
    });
    const j = (await res.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!res.ok || !j.access_token) {
      if (j.error === 'invalid_grant') throw new ConnError(`${def.name}'s sign-in expired or was revoked. Sign in with Google again in Connections.`);
      throw new ConnError(`Google: ${j.error_description ?? j.error ?? res.status}`);
    }
    access = { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return access.token;
  };
}

/**
 * Why a Google connection can't be used yet (no client, not signed in, or
 * signed in before writing was turned on), or undefined if it's ready.
 */
export async function signInProblem(ctx: DriverContext<GoogleDef>, writeHint: string): Promise<ConnStatus | undefined> {
  if (!(await readGoogleClient(ctx.secrets))) return { ok: false, message: 'Set up Google sign-in first.', needsSignIn: true };
  if (!(await ctx.secret('refresh-token'))) return { ok: false, message: 'Not signed in yet.', needsSignIn: true };
  const granted = ((await ctx.secret('scopes')) ?? '').split(' ');
  if (scopesFor(ctx.def).some((s) => !granted.includes(s))) {
    return { ok: false, message: `Writing was turned on after you signed in. Sign in again to allow ${writeHint}.`, needsSignIn: true };
  }
}
