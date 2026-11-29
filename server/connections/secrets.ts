/**
 * Where connection credentials live. By default: .guildhall/secrets.json,
 * readable only by your macOS user (mode 600) and ignored by git. Set
 * GUILDHALL_SECRETS=keychain to use the macOS login Keychain instead
 * (service "guildhall"), so tokens are also encrypted at rest.
 *
 * Secrets are never sent to the browser and never put in an agent's prompt.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface SecretStore {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Where secrets are kept, for the UI. */
  readonly where: string;
}

const SERVICE = 'guildhall';

/** macOS Keychain through /usr/bin/security. Values go in on stdin, never on the command line. */
export class KeychainStore implements SecretStore {
  readonly where = 'macOS Keychain';

  get(name: string) {
    return new Promise<string | undefined>((resolve) => {
      execFile('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], { timeout: 15_000 }, (err, out) =>
        resolve(err ? undefined : out.replace(/\n$/, '')),
      );
    });
  }

  set(name: string, value: string) {
    // `security -i` reads commands from stdin, which keeps the secret out of `ps`.
    const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    if (/[\r\n]/.test(value)) value = value.replace(/[\r\n]+/g, '');
    return new Promise<void>((resolve, reject) => {
      const p = spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'], timeout: 15_000 });
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      p.on('error', reject);
      p.on('close', (code) => (code === 0 && !err.trim() ? resolve() : reject(new Error(`Keychain: ${err.trim() || `exit ${code}`}`))));
      p.stdin.end(`add-generic-password -U -s ${SERVICE} -a ${q(name)} -l ${q(`Guildhall: ${name}`)} -w ${q(value)}\n`);
    });
  }

  delete(name: string) {
    return new Promise<void>((resolve) => execFile('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', name], { timeout: 15_000 }, () => resolve()));
  }
}

/** A JSON file only the current user can read. */
export class FileStore implements SecretStore {
  readonly where: string;
  constructor(private file: string) {
    this.where = file;
  }

  private async read(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  private async write(data: Record<string, string>) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
    await fs.chmod(this.file, 0o600);
  }

  async get(name: string) {
    return (await this.read())[name];
  }
  async set(name: string, value: string) {
    await this.write({ ...(await this.read()), [name]: value });
  }
  async delete(name: string) {
    const d = await this.read();
    delete d[name];
    await this.write(d);
  }
}

export class MemoryStore implements SecretStore {
  readonly where = 'memory';
  data = new Map<string, string>();
  async get(name: string) {
    return this.data.get(name);
  }
  async set(name: string, value: string) {
    this.data.set(name, value);
  }
  async delete(name: string) {
    this.data.delete(name);
  }
}

export function defaultSecretStore(root: string): SecretStore {
  if (process.env.GUILDHALL_SECRETS === 'keychain' && process.platform === 'darwin') return new KeychainStore();
  return new FileStore(path.join(root, '.guildhall', 'secrets.json'));
}

/** Secret names: one namespace per connection, so removing a connection removes its secrets. */
export const secretName = (connectionId: string, key: string) => `${connectionId}.${key}`;
export const GOOGLE_CLIENT_SECRET = 'google-oauth-client';
