import { describe, expect, it } from 'vitest';
import { GdriveConnection } from '../../src/core/connections';
import { buildQuery, capText, driveId, gdriveDriver, isDriveQuery, MAX_CHARS, multipartBody, quote, readPlan } from './gdrive';
import { scopesFor } from './google';
import { GOOGLE_CLIENT_SECRET, MemoryStore, secretName } from './secrets';

describe('drive queries', () => {
  it('turns plain words into a name-or-contents search without trashed files', () => {
    expect(buildQuery('budget 2026')).toBe("(name contains 'budget 2026' or fullText contains 'budget 2026') and trashed = false");
    expect(buildQuery('  ')).toBe('trashed = false');
  });
  it('escapes quotes and backslashes so words cannot break out of the string', () => {
    expect(quote("Sam's \\ notes")).toBe("'Sam\\'s \\\\ notes'");
    expect(buildQuery("Sam's plan")).toBe("(name contains 'Sam\\'s plan' or fullText contains 'Sam\\'s plan') and trashed = false");
  });
  it('passes Drive query syntax through', () => {
    const q = "mimeType = 'application/vnd.google-apps.spreadsheet'";
    expect(isDriveQuery(q)).toBe(true);
    expect(buildQuery(q)).toBe(`(${q}) and trashed = false`);
    expect(buildQuery("'abc' in parents")).toBe("('abc' in parents) and trashed = false");
    expect(buildQuery('trashed = true')).toBe('trashed = true');
  });
  it('treats ordinary sentences as words', () => {
    expect(isDriveQuery('what contains the invoice')).toBe(false);
    expect(isDriveQuery('name of the owner')).toBe(false);
  });
  it('accepts only real Drive ids', () => {
    expect(driveId({ id: '1AbC_d-9' }, 'id')).toBe('1AbC_d-9');
    expect(driveId({}, 'folder_id', 'root')).toBe('root');
    expect(() => driveId({ id: "x' or '1'='1" }, 'id')).toThrow(/not a Drive id/);
  });
});

describe('drive reading', () => {
  it('exports Google files to text and downloads plain text', () => {
    expect(readPlan('application/vnd.google-apps.document')).toEqual({ how: 'export', mimeType: 'text/plain' });
    expect(readPlan('application/vnd.google-apps.spreadsheet')).toMatchObject({ how: 'export', mimeType: 'text/csv' });
    expect(readPlan('application/vnd.google-apps.presentation')).toEqual({ how: 'export', mimeType: 'text/plain' });
    expect(readPlan('text/markdown')).toEqual({ how: 'download' });
    expect(readPlan('application/json')).toEqual({ how: 'download' });
    expect(readPlan('application/ld+json')).toEqual({ how: 'download' });
  });
  it('refuses folders and binaries politely', () => {
    expect(readPlan('application/vnd.google-apps.folder')).toMatchObject({ how: 'refuse', reason: expect.stringMatching(/list_folder/) });
    expect(readPlan('application/pdf')).toMatchObject({ how: 'refuse', reason: expect.stringMatching(/can't be read as text/) });
    expect(readPlan('image/png').how).toBe('refuse');
    expect(readPlan('application/vnd.google-apps.form').how).toBe('refuse');
  });
  it('caps long text and says so', () => {
    expect(capText('short')).toEqual({ text: 'short', truncated: false });
    const r = capText('a'.repeat(MAX_CHARS + 10));
    expect(r.truncated).toBe(true);
    expect(r.text.endsWith('…(truncated)')).toBe(true);
  });
  it('builds a multipart upload with metadata then content', () => {
    const b = multipartBody({ name: 'Notes' }, 'Hello', 'XYZ');
    expect(b).toBe('--XYZ\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{"name":"Notes"}\r\n--XYZ\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nHello\r\n--XYZ--\r\n');
  });
});

describe('drive driver', () => {
  const def = (write: 'off' | 'ask' | 'allow') => GdriveConnection.parse({ id: 'drive', name: 'Drive', kind: 'gdrive', permissions: { write } });

  it('asks for drive.file only when writing is allowed', () => {
    expect(scopesFor(def('off'))).toEqual(['https://www.googleapis.com/auth/drive.readonly']);
    expect(scopesFor(def('ask'))).toEqual(['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file']);
  });

  async function driver(write: 'off' | 'ask' | 'allow', routes: (url: string, init?: RequestInit) => Response) {
    const secrets = new MemoryStore();
    await secrets.set(GOOGLE_CLIENT_SECRET, JSON.stringify({ clientId: 'id', clientSecret: 'secret' }));
    await secrets.set(secretName('drive', 'refresh-token'), 'refresh');
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'tok', expires_in: 3600 });
      return routes(url, init);
    }) as typeof fetch;
    const d = def(write);
    const drv = gdriveDriver({ def: d, secrets, secret: (k) => secrets.get(secretName(d.id, k)), fetch: fetchFn, log: () => {} });
    return { drv, calls };
  }

  it('hides create_doc when writing is off', async () => {
    const { drv } = await driver('off', () => Response.json({}));
    expect((await drv.tools()).map((t) => t.name)).toEqual(['search', 'read_file', 'list_folder']);
  });

  it('exports a Doc and refuses a PDF', async () => {
    const { drv, calls } = await driver('ask', (url) => {
      if (url.includes('/files/doc1/export')) return new Response('Hello from the doc');
      if (url.includes('/files/doc1?')) return Response.json({ id: 'doc1', name: 'Plan', mimeType: 'application/vnd.google-apps.document' });
      if (url.includes('/files/pdf1?')) return Response.json({ id: 'pdf1', name: 'Scan', mimeType: 'application/pdf' });
      return new Response('{}', { status: 404 });
    });
    const r = await drv.call('read_file', { id: 'doc1' });
    expect(r.data).toMatchObject({ name: 'Plan', text: 'Hello from the doc', truncated: false });
    expect(calls.some((c) => c.url.includes('export?mimeType=text%2Fplain'))).toBe(true);
    const pdf = await drv.call('read_file', { id: 'pdf1' });
    expect(pdf.message).toMatch(/Scan: .*can't be read as text/);
  });

  it('creates a Doc with a converting multipart upload', async () => {
    const { drv, calls } = await driver('allow', () => Response.json({ id: 'new1', name: 'Notes', webViewLink: 'https://docs.google.com/document/d/new1' }));
    const r = await drv.call('create_doc', { title: 'Notes\nBcc', body: 'Line one' });
    expect(r.message).toMatch(/Created the Google Doc “Notes” .*new1/);
    const up = calls.find((c) => c.url.startsWith('https://www.googleapis.com/upload/drive/v3/files'))!;
    expect(up.url).toMatch(/uploadType=multipart/);
    expect(String(up.init?.body)).toContain('"name":"Notes Bcc","mimeType":"application/vnd.google-apps.document"');
    expect(String(up.init?.body)).toContain('Line one');
  });
});
