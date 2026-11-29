/**
 * Guildhall's database: one SQLite file (.guildhall/guildhall.db) for
 * everything structured that projects share, so it can be searched and shown
 * as tables instead of living in loose text files.
 *
 *   messages  every conversation: your chats, group chats, agent hand-offs
 *   tasks     things to do, with status, priority, owner and due date
 *   contacts  people and organisations
 *   notes     notes, decisions and facts worth keeping
 *
 * Every row belongs to a project (or standalone agent). Full-text search
 * covers messages, tasks, contacts and notes. Uses Node's built-in SQLite.
 */
import { randomUUID } from 'node:crypto';
import type { Step } from '../../src/runtime/types';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

// Loaded with require: Vite's dev server and Vitest don't know the node:sqlite builtin yet.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
type DatabaseSync = DatabaseSyncType;

const MIGRATIONS: string[] = [
  `
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    project_id TEXT,
    at INTEGER NOT NULL,
    sender TEXT NOT NULL,
    recipients TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    approval_id TEXT,
    meta TEXT
  );
  CREATE INDEX messages_thread ON messages(thread, at);
  CREATE INDEX messages_project ON messages(project_id, at);

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    priority INTEGER NOT NULL DEFAULT 3,
    owner TEXT,
    due TEXT,
    source TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX tasks_project ON tasks(project_id, status, priority);

  CREATE TABLE contacts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    organization TEXT,
    notes TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX contacts_project ON contacts(project_id, name);

  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX notes_project ON notes(project_id, created_at);

  CREATE VIRTUAL TABLE search USING fts5(kind UNINDEXED, ref UNINDEXED, project_id UNINDEXED, title, body);
  `,
];

export const TASK_STATUSES = ['open', 'in_progress', 'waiting', 'done', 'dropped'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const NOTE_KINDS = ['note', 'decision', 'fact'] as const;

export type MessageKind = 'message' | 'task' | 'result' | 'error' | 'approval' | 'system';

export interface Message {
  id: string;
  thread: string;
  projectId: string | null;
  at: number;
  /** "user", "chief-of-staff", "system", or an agent as "project/agent". */
  from: string;
  to: string[];
  kind: MessageKind;
  text: string;
  approvalId?: string;
  steps?: Step[];
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  details: string;
  status: TaskStatus;
  priority: number;
  owner: string | null;
  due: string | null;
  source: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface Contact {
  id: string;
  projectId: string;
  name: string;
  email: string | null;
  phone: string | null;
  organization: string | null;
  notes: string;
  tags: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface Note {
  id: string;
  projectId: string;
  kind: (typeof NOTE_KINDS)[number];
  title: string;
  body: string;
  tags: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface SearchHit {
  kind: 'message' | 'task' | 'contact' | 'note';
  ref: string;
  projectId: string;
  title: string;
  snippet: string;
}

type Row = Record<string, unknown>;
const shortId = () => randomUUID().slice(0, 8);

const toMessage = (r: Row): Message => ({
  id: r.id as string,
  thread: r.thread as string,
  projectId: (r.project_id as string) ?? null,
  at: r.at as number,
  from: r.sender as string,
  to: JSON.parse((r.recipients as string) || '[]'),
  kind: r.kind as MessageKind,
  text: r.text as string,
  ...(r.approval_id ? { approvalId: r.approval_id as string } : {}),
  ...(r.meta ? (JSON.parse(r.meta as string) as { steps?: Step[] }) : {}),
});
const toTask = (r: Row): Task => ({
  id: r.id as string,
  projectId: r.project_id as string,
  title: r.title as string,
  details: r.details as string,
  status: r.status as TaskStatus,
  priority: r.priority as number,
  owner: (r.owner as string) ?? null,
  due: (r.due as string) ?? null,
  source: (r.source as string) ?? null,
  createdBy: r.created_by as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});
const toContact = (r: Row): Contact => ({
  id: r.id as string,
  projectId: r.project_id as string,
  name: r.name as string,
  email: (r.email as string) ?? null,
  phone: (r.phone as string) ?? null,
  organization: (r.organization as string) ?? null,
  notes: r.notes as string,
  tags: r.tags as string,
  createdBy: r.created_by as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});
const toNote = (r: Row): Note => ({
  id: r.id as string,
  projectId: r.project_id as string,
  kind: r.kind as Note['kind'],
  title: r.title as string,
  body: r.body as string,
  tags: r.tags as string,
  createdBy: r.created_by as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

/** Turn free text into a safe FTS5 query: each word as a prefix match. */
export function ftsQuery(q: string): string {
  const words = q.match(/[\p{L}\p{N}@._-]+/gu) ?? [];
  return words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
}

export class GuildDb {
  readonly db: DatabaseSync;
  private listeners = new Set<(m: Message) => void>();

  constructor(file: string | ':memory:', private now: () => number = Date.now) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  static open(root: string) {
    return new GuildDb(path.join(root, '.guildhall', 'guildhall.db'));
  }

  private migrate() {
    const v = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    for (let i = v; i < MIGRATIONS.length; i++) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[i]);
        this.db.exec(`PRAGMA user_version = ${i + 1}`);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  close() {
    this.db.close();
  }

  private index(kind: SearchHit['kind'], ref: string, projectId: string | null, title: string, body: string) {
    this.db.prepare('DELETE FROM search WHERE kind = ? AND ref = ?').run(kind, ref);
    this.db.prepare('INSERT INTO search (kind, ref, project_id, title, body) VALUES (?, ?, ?, ?, ?)').run(kind, ref, projectId ?? '', title, body);
  }

  // ------------------------------------------------------------ messages

  onMessage(fn: (m: Message) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  addMessage(m: Omit<Message, 'id' | 'at'> & { at?: number }): Message {
    const msg: Message = { ...m, id: randomUUID(), at: m.at ?? this.now() };
    this.db
      .prepare('INSERT INTO messages (id, thread, project_id, at, sender, recipients, kind, text, approval_id, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(msg.id, msg.thread, msg.projectId, msg.at, msg.from, JSON.stringify(msg.to), msg.kind, msg.text, msg.approvalId ?? null, msg.steps?.length ? JSON.stringify({ steps: msg.steps }) : null);
    this.index('message', msg.id, msg.projectId, msg.from, msg.text);
    for (const l of this.listeners) l(msg);
    return msg;
  }

  /** The latest messages in a thread, oldest first. */
  thread(thread: string, limit = 200, before?: number): Message[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE thread = ? AND at < ? ORDER BY at DESC LIMIT ?')
      .all(thread, before ?? Number.MAX_SAFE_INTEGER, limit) as Row[];
    return rows.reverse().map(toMessage);
  }

  /** Everything an agent said or was sent, across threads, oldest first. */
  agentHistory(agent: string, limit = 200): Message[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE sender = ? OR recipients LIKE ? ORDER BY at DESC LIMIT ?`)
      .all(agent, `%${JSON.stringify(agent)}%`, limit) as Row[];
    return rows.reverse().map(toMessage);
  }

  /** One row per thread: its latest message and message count. */
  threads(): { thread: string; projectId: string | null; count: number; last: Message }[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, c.count FROM messages m
         JOIN (SELECT thread, MAX(at) AS at, COUNT(*) AS count FROM messages GROUP BY thread) c ON c.thread = m.thread AND c.at = m.at
         ORDER BY m.at DESC`,
      )
      .all() as Row[];
    const seen = new Set<string>();
    return rows
      .filter((r) => (seen.has(r.thread as string) ? false : (seen.add(r.thread as string), true)))
      .map((r) => ({ thread: r.thread as string, projectId: (r.project_id as string) ?? null, count: r.count as number, last: toMessage(r) }));
  }

  // ------------------------------------------------------------ tasks

  addTask(t: { projectId: string; title: string; details?: string; status?: TaskStatus; priority?: number; owner?: string | null; due?: string | null; source?: string | null; createdBy: string }): Task {
    const at = this.now();
    const id = shortId();
    const status = t.status ?? 'open';
    if (!TASK_STATUSES.includes(status)) throw new Error(`status must be one of ${TASK_STATUSES.join(', ')}`);
    const priority = Math.min(Math.max(Math.round(t.priority ?? 3), 1), 4);
    this.db
      .prepare('INSERT INTO tasks (id, project_id, title, details, status, priority, owner, due, source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, t.projectId, t.title, t.details ?? '', status, priority, t.owner ?? null, t.due ?? null, t.source ?? null, t.createdBy, at, at);
    const task = this.getTask(id)!;
    this.index('task', id, t.projectId, task.title, task.details);
    return task;
  }

  getTask(id: string) {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
    return r ? toTask(r) : undefined;
  }

  updateTask(id: string, patch: Partial<Pick<Task, 'title' | 'details' | 'status' | 'priority' | 'owner' | 'due'>>): Task {
    const t = this.getTask(id);
    if (!t) throw new Error(`no task ${id}`);
    if (patch.status && !TASK_STATUSES.includes(patch.status)) throw new Error(`status must be one of ${TASK_STATUSES.join(', ')}`);
    const n = { ...t, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Task;
    n.priority = Math.min(Math.max(Math.round(n.priority), 1), 4);
    this.db
      .prepare('UPDATE tasks SET title = ?, details = ?, status = ?, priority = ?, owner = ?, due = ?, updated_at = ? WHERE id = ?')
      .run(n.title, n.details, n.status, n.priority, n.owner, n.due, this.now(), id);
    this.index('task', id, n.projectId, n.title, n.details);
    return this.getTask(id)!;
  }

  tasks(projectIds: string[], opts: { status?: string; owner?: string; includeDone?: boolean } = {}): Task[] {
    if (!projectIds.length) return [];
    const where = [`project_id IN (${projectIds.map(() => '?').join(',')})`];
    const args: (string | number)[] = [...projectIds];
    if (opts.status) {
      where.push('status = ?');
      args.push(opts.status);
    } else if (!opts.includeDone) where.push("status NOT IN ('done', 'dropped')");
    if (opts.owner) {
      where.push('owner = ?');
      args.push(opts.owner);
    }
    return (this.db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY priority, COALESCE(due, '9999'), created_at`).all(...args) as Row[]).map(toTask);
  }

  // ------------------------------------------------------------ contacts

  saveContact(c: { id?: string; projectId: string; name: string; email?: string | null; phone?: string | null; organization?: string | null; notes?: string; tags?: string; createdBy: string }): Contact {
    const at = this.now();
    // Same email in the same project = same person: update instead of duplicating.
    const existing = c.id
      ? this.getContact(c.id)
      : c.email
        ? (this.db.prepare('SELECT * FROM contacts WHERE project_id = ? AND lower(email) = lower(?)').get(c.projectId, c.email) as Row | undefined)
        : undefined;
    const prev = existing && 'created_by' in (existing as object) ? toContact(existing as Row) : (existing as Contact | undefined);
    const id = prev?.id ?? shortId();
    const merged = {
      name: c.name || prev?.name || '',
      email: c.email ?? prev?.email ?? null,
      phone: c.phone ?? prev?.phone ?? null,
      organization: c.organization ?? prev?.organization ?? null,
      notes: c.notes ?? prev?.notes ?? '',
      tags: c.tags ?? prev?.tags ?? '',
    };
    if (prev) {
      this.db
        .prepare('UPDATE contacts SET name = ?, email = ?, phone = ?, organization = ?, notes = ?, tags = ?, updated_at = ? WHERE id = ?')
        .run(merged.name, merged.email, merged.phone, merged.organization, merged.notes, merged.tags, at, id);
    } else {
      this.db
        .prepare('INSERT INTO contacts (id, project_id, name, email, phone, organization, notes, tags, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, c.projectId, merged.name, merged.email, merged.phone, merged.organization, merged.notes, merged.tags, c.createdBy, at, at);
    }
    const out = this.getContact(id)!;
    this.index('contact', id, out.projectId, out.name, [out.email, out.organization, out.notes, out.tags].filter(Boolean).join(' '));
    return out;
  }

  getContact(id: string) {
    const r = this.db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) as Row | undefined;
    return r ? toContact(r) : undefined;
  }

  contacts(projectIds: string[]): Contact[] {
    if (!projectIds.length) return [];
    return (this.db.prepare(`SELECT * FROM contacts WHERE project_id IN (${projectIds.map(() => '?').join(',')}) ORDER BY name`).all(...projectIds) as Row[]).map(toContact);
  }

  // ------------------------------------------------------------ notes

  addNote(n: { projectId: string; kind?: Note['kind']; title: string; body?: string; tags?: string; createdBy: string }): Note {
    const at = this.now();
    const id = shortId();
    const kind = n.kind ?? 'note';
    if (!NOTE_KINDS.includes(kind)) throw new Error(`kind must be one of ${NOTE_KINDS.join(', ')}`);
    this.db
      .prepare('INSERT INTO notes (id, project_id, kind, title, body, tags, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, n.projectId, kind, n.title, n.body ?? '', n.tags ?? '', n.createdBy, at, at);
    this.index('note', id, n.projectId, n.title, `${n.body ?? ''} ${n.tags ?? ''}`);
    return toNote(this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as Row);
  }

  notes(projectIds: string[], kind?: string): Note[] {
    if (!projectIds.length) return [];
    const args: string[] = [...projectIds];
    let sql = `SELECT * FROM notes WHERE project_id IN (${projectIds.map(() => '?').join(',')})`;
    if (kind) {
      sql += ' AND kind = ?';
      args.push(kind);
    }
    return (this.db.prepare(`${sql} ORDER BY created_at DESC`).all(...args) as Row[]).map(toNote);
  }

  // ------------------------------------------------------------ search

  search(query: string, projectIds: string[], limit = 30): SearchHit[] {
    const q = ftsQuery(query);
    if (!q || !projectIds.length) return [];
    return (
      this.db
        .prepare(
          `SELECT kind, ref, project_id, title, snippet(search, 4, '[', ']', '…', 12) AS snippet FROM search
           WHERE search MATCH ? AND project_id IN (${projectIds.map(() => '?').join(',')}) ORDER BY rank LIMIT ?`,
        )
        .all(q, ...projectIds, limit) as Row[]
    ).map((r) => ({ kind: r.kind as SearchHit['kind'], ref: r.ref as string, projectId: r.project_id as string, title: r.title as string, snippet: r.snippet as string }));
  }
}
