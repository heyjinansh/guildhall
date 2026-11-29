/**
 * Google Drive, through the Drive v3 REST API, signed in with OAuth like Gmail.
 * One connection per Google account.
 *
 * Reading uses the drive.readonly scope. Writing (when allowed) adds only
 * drive.file, which covers files Guildhall itself creates: an agent can make a
 * new Doc, but the token cannot edit, share or delete anything else in the Drive.
 */
import type { Connection } from '../../src/core/connections';
import { googleTokens, signInProblem } from './google';
import { argStr, CallResult, ConnError, ConnStatus, ConnTool, Driver, DriverContext, str } from './types';

type GdriveDef = Extract<Connection, { kind: 'gdrive' }>;

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
const GDOC = 'application/vnd.google-apps.document';
const FILE_FIELDS = 'id,name,mimeType,modifiedTime,owners(displayName,emailAddress),webViewLink';

/** Most text an agent gets back from one file. */
export const MAX_CHARS = 50_000;
/** Most bytes downloaded from a plain file (a little over MAX_CHARS, for multi-byte text). */
const MAX_BYTES = 200_000;

// ---------------------------------------------------------------- queries

/** A Drive query string literal: backslashes and quotes escaped, line breaks removed. */
export const quote = (s: string) => `'${s.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Does this look like Drive query syntax (`name contains 'x'`, `mimeType = '…'`) rather than plain words? */
export const isDriveQuery = (q: string) =>
  /\b(name|fullText|mimeType|modifiedTime|createdTime|viewedByMeTime|trashed|starred|sharedWithMe|properties|parents|owners|writers|readers)\s*(=|!=|<=|>=|<|>|contains\b|has\b)|'[^']*'\s+in\s+(parents|owners|writers|readers)\b/.test(q);

/**
 * The `q` for a search. Plain words match file names or contents; Drive query
 * syntax is passed through. Trashed files are left out unless the query asks about them.
 */
export function buildQuery(input: string): string {
  const q = input.trim();
  const notTrashed = 'trashed = false';
  if (!q) return notTrashed;
  if (isDriveQuery(q)) return /\btrashed\b/.test(q) ? q : `(${q}) and ${notTrashed}`;
  const t = quote(q);
  return `(name contains ${t} or fullText contains ${t}) and ${notTrashed}`;
}

/** Drive ids are letters, digits, `-` and `_`; checked so they can go into a query safely. */
export function driveId(a: Record<string, unknown>, key: string, fallback?: string): string {
  const v = argStr(a, key, fallback === undefined) || fallback!;
  if (!/^[A-Za-z0-9_-]+$/.test(v)) throw new ConnError(`${key} is not a Drive id: ${v}`);
  return v;
}

// ---------------------------------------------------------------- reading

export type ReadPlan =
  | { how: 'export'; mimeType: string; note?: string }
  | { how: 'download' }
  | { how: 'refuse'; reason: string };

const TEXT_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/x-sh',
  'application/sql',
  'application/x-httpd-php',
  'application/rtf',
  'application/x-tex',
]);

/** How to get readable text out of a file of this type. */
export function readPlan(mimeType: string): ReadPlan {
  switch (mimeType) {
    case GDOC:
      return { how: 'export', mimeType: 'text/plain' };
    case 'application/vnd.google-apps.spreadsheet':
      return { how: 'export', mimeType: 'text/csv', note: 'Only the first sheet is included (Drive exports one sheet as CSV).' };
    case 'application/vnd.google-apps.presentation':
      return { how: 'export', mimeType: 'text/plain' };
    case FOLDER:
      return { how: 'refuse', reason: 'This is a folder. Use list_folder to see what is in it.' };
    case 'application/vnd.google-apps.shortcut':
      return { how: 'refuse', reason: 'This is a shortcut. Search for the file it points to and read that.' };
  }
  if (mimeType.startsWith('application/vnd.google-apps.')) {
    return { how: 'refuse', reason: `Google ${mimeType.split('.').pop()} files can't be read as text. Open the link instead.` };
  }
  if (mimeType.startsWith('text/') || TEXT_TYPES.has(mimeType) || /\+(json|xml)$/.test(mimeType)) return { how: 'download' };
  return {
    how: 'refuse',
    reason: `This is a ${mimeType} file, which can't be read as text here (only Google Docs, Sheets, Slides and plain-text files can). Share the link with the user instead.`,
  };
}

/** Cap text at MAX_CHARS, saying so when it was cut. */
export function capText(text: string, cut = false): { text: string; truncated: boolean } {
  if (text.length > MAX_CHARS) return { text: `${text.slice(0, MAX_CHARS)}\n…(truncated)`, truncated: true };
  return { text: cut ? `${text}\n…(truncated)` : text, truncated: cut };
}

// ---------------------------------------------------------------- writing

/** A multipart/related upload body: JSON metadata, then the plain-text content. */
export function multipartBody(meta: Record<string, unknown>, text: string, boundary: string): string {
  return [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(meta),
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    text,
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

// ---------------------------------------------------------------- driver

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  owners?: { displayName?: string; emailAddress?: string }[];
  webViewLink?: string;
}

const summary = (f: DriveFile) => ({
  id: f.id,
  name: f.name,
  mimeType: f.mimeType,
  modifiedTime: f.modifiedTime,
  owners: (f.owners ?? []).map((o) => o.emailAddress ?? o.displayName).filter(Boolean),
  webViewLink: f.webViewLink,
});

export function gdriveDriver(ctx: DriverContext<GdriveDef>): Driver {
  const { def } = ctx;
  const token = googleTokens(ctx);
  const who = def.account ?? def.name;

  async function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const res = await ctx.fetch(url, { method: init.method ?? 'GET', headers: { authorization: `Bearer ${await token()}`, ...init.headers }, body: init.body });
    if (!res.ok && res.status !== 206) {
      const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new ConnError(`Google Drive: ${j.error?.message ?? `HTTP ${res.status}`}`);
    }
    return res;
  }
  const api = async <T>(pathAndQuery: string): Promise<T> => (await (await request(`${API}${pathAndQuery}`)).json()) as T;

  const listParams = (q: string, max: number, orderBy?: string) =>
    new URLSearchParams({
      q,
      pageSize: String(max),
      fields: `files(${FILE_FIELDS})`,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      ...(orderBy ? { orderBy } : {}),
    });
  const maxOf = (a: Record<string, unknown>) => Math.min(Math.max(Number(a.max) || 20, 1), 100);

  async function readFile(id: string): Promise<CallResult> {
    const f = await api<DriveFile>(`/files/${id}?fields=${FILE_FIELDS},size&supportsAllDrives=true`);
    const plan = readPlan(f.mimeType);
    const meta = summary(f);
    if (plan.how === 'refuse') return { message: `${f.name}: ${plan.reason}`, data: meta };
    let text: string;
    let cut = false;
    if (plan.how === 'export') {
      const res = await request(`${API}/files/${id}/export?mimeType=${encodeURIComponent(plan.mimeType)}`);
      text = await res.text();
    } else {
      const res = await request(`${API}/files/${id}?alt=media&supportsAllDrives=true`, { headers: { range: `bytes=0-${MAX_BYTES - 1}` } });
      const buf = Buffer.from(await res.arrayBuffer());
      cut = (f.size ? Number(f.size) : buf.length) > buf.length || buf.length >= MAX_BYTES;
      text = buf.subarray(0, MAX_BYTES).toString('utf8');
      if (cut) text = text.replace(/�$/, ''); // a multi-byte character split at the cut
    }
    const r = capText(text, cut);
    const notes = [plan.how === 'export' ? plan.note : undefined, r.truncated ? `Truncated to the first ${MAX_CHARS.toLocaleString('en')} characters; open the link for the rest.` : undefined].filter(Boolean);
    return { message: `${f.name} from ${who}${notes.length ? `. ${notes.join(' ')}` : ''}`, data: { ...meta, truncated: r.truncated, text: r.text } };
  }

  async function createDoc(a: Record<string, unknown>): Promise<CallResult> {
    const title = argStr(a, 'title', true).replace(/[\r\n]+/g, ' ').trim();
    const boundary = `guildhall-${Math.random().toString(36).slice(2)}`;
    const res = await request(`${UPLOAD}?uploadType=multipart&fields=id,name,webViewLink`, {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body: multipartBody({ name: title, mimeType: GDOC }, argStr(a, 'body'), boundary),
    });
    const f = (await res.json()) as DriveFile;
    return { message: `Created the Google Doc “${f.name}” in ${who}: ${f.webViewLink ?? f.id}`, data: { id: f.id, name: f.name, webViewLink: f.webViewLink } };
  }

  const tools: ConnTool[] = [
    {
      name: 'search',
      effect: 'read',
      description: `Search ${who}'s Google Drive. Plain words match file names and contents; Drive query syntax also works (e.g. "mimeType = 'application/vnd.google-apps.spreadsheet' and modifiedTime > '2026-01-01'"). Returns id, name, mimeType, modifiedTime, owners, webViewLink. Empty query lists recent files.`,
      inputSchema: { type: 'object', properties: { query: str('Words to look for, or a Drive query'), max: { type: 'number', description: 'Most results, 1-100 (default 20)' } } },
    },
    {
      name: 'read_file',
      effect: 'read',
      description: `Read a file from ${who}'s Drive as text: Google Docs and Slides as plain text, Sheets as CSV (first sheet), and plain-text files as they are. Long files are truncated. PDFs, images and other binaries can't be read.`,
      inputSchema: { type: 'object', properties: { id: str('File id from search or list_folder') }, required: ['id'] },
    },
    {
      name: 'list_folder',
      effect: 'read',
      description: `List what is in a folder of ${who}'s Drive (folders first).`,
      inputSchema: { type: 'object', properties: { folder_id: str('Folder id (default: My Drive)'), max: { type: 'number', description: 'Most results, 1-100 (default 20)' } } },
    },
    {
      name: 'create_doc',
      effect: 'write',
      description: `Create a new Google Doc in ${who}'s My Drive with a title and plain-text body. Returns its link. It can't change existing files.`,
      inputSchema: { type: 'object', properties: { title: str('Document title'), body: str('Plain-text content') }, required: ['title'] },
      summarize: (a) => `Create a Google Doc in ${who}: ${argStr(a, 'title')}`,
      preview: (a) => [`Drive: ${who}`, `Title: ${argStr(a, 'title')}`, '', argStr(a, 'body')].join('\n'),
    },
  ];

  return {
    async tools() {
      // Without drive.file the token can't create anything, so don't offer it.
      return def.permissions.write === 'off' ? tools.filter((t) => t.effect === 'read') : tools;
    },
    async call(tool, a): Promise<CallResult> {
      switch (tool) {
        case 'search': {
          const query = argStr(a, 'query');
          const r = await api<{ files: DriveFile[] }>(`/files?${listParams(buildQuery(query), maxOf(a), query.trim() ? undefined : 'modifiedTime desc')}`);
          return { message: `${r.files.length} file(s) in ${who}`, data: r.files.map(summary) };
        }
        case 'read_file':
          return readFile(driveId(a, 'id'));
        case 'list_folder': {
          const folder = driveId(a, 'folder_id', 'root');
          const r = await api<{ files: DriveFile[] }>(`/files?${listParams(`${quote(folder)} in parents and trashed = false`, maxOf(a), 'folder,name')}`);
          return { message: `${r.files.length} item(s) in ${folder === 'root' ? 'My Drive' : `folder ${folder}`}`, data: r.files.map(summary) };
        }
        case 'create_doc':
          return createDoc(a);
      }
      throw new ConnError(`unknown Google Drive tool ${tool}`);
    },
    async status(): Promise<ConnStatus> {
      const problem = await signInProblem(ctx, 'creating Docs');
      if (problem) return problem;
      try {
        const r = await api<{ user?: { emailAddress?: string } }>('/about?fields=user(emailAddress)');
        return { ok: true, message: `Signed in as ${r.user?.emailAddress ?? 'unknown'}` };
      } catch (e) {
        return { ok: false, message: (e as Error).message, needsSignIn: /sign in/i.test((e as Error).message) };
      }
    },
  };
}
