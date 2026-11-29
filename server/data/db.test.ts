import { describe, expect, it } from 'vitest';
import { ftsQuery, GuildDb } from './db';

const fresh = () => {
  let t = 1000;
  return new GuildDb(':memory:', () => t++);
};

describe('guildhall database', () => {
  it('keeps threads in order and finds an agent’s history across threads', () => {
    const db = fresh();
    db.addMessage({ thread: 'group:ea', projectId: 'ea', from: 'user', to: ['ea/generalist'], kind: 'message', text: 'Triage my inbox' });
    db.addMessage({ thread: 'group:ea', projectId: 'ea', from: 'ea/generalist', to: ['ea/triager'], kind: 'task', text: 'Sort today’s mail' });
    db.addMessage({ thread: 'dm:ea/triager', projectId: 'ea', from: 'user', to: ['ea/triager'], kind: 'message', text: 'Skip newsletters' });
    expect(db.thread('group:ea').map((m) => m.text)).toEqual(['Triage my inbox', 'Sort today’s mail']);
    expect(db.agentHistory('ea/triager').map((m) => m.text)).toEqual(['Sort today’s mail', 'Skip newsletters']);
    expect(db.threads().map((t) => t.thread)).toEqual(['dm:ea/triager', 'group:ea']);
  });

  it('tracks tasks with status and priority, hiding finished ones by default', () => {
    const db = fresh();
    const a = db.addTask({ projectId: 'ea', title: 'Reply to Sam', priority: 1, createdBy: 'ea/generalist' });
    db.addTask({ projectId: 'ea', title: 'Book flights', priority: 2, createdBy: 'user' });
    db.updateTask(a.id, { status: 'done' });
    expect(db.tasks(['ea']).map((t) => t.title)).toEqual(['Book flights']);
    expect(db.tasks(['ea'], { includeDone: true })).toHaveLength(2);
    expect(() => db.updateTask(a.id, { status: 'nope' as never })).toThrow(/status/);
  });

  it('merges contacts with the same email instead of duplicating them', () => {
    const db = fresh();
    db.saveContact({ projectId: 'ea', name: 'Sam', email: 'sam@x.com', createdBy: 'user' });
    db.saveContact({ projectId: 'ea', name: 'Sam Lee', email: 'SAM@x.com', organization: 'Acme', createdBy: 'ea/generalist' });
    const all = db.contacts(['ea']);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ name: 'Sam Lee', organization: 'Acme' });
  });

  it('searches across tasks, contacts, notes and messages, only in allowed projects', () => {
    const db = fresh();
    db.addTask({ projectId: 'ea', title: 'Renew passport', createdBy: 'user' });
    db.addNote({ projectId: 'ea', kind: 'decision', title: 'Passport via courier', body: 'Use the express service', createdBy: 'user' });
    db.addNote({ projectId: 'other', title: 'Passport photos', createdBy: 'user' });
    const hits = db.search('passp', ['ea']);
    expect(hits.map((h) => h.kind).sort()).toEqual(['note', 'task']);
    expect(db.search('passport', [])).toEqual([]);
  });

  it('turns user text into a safe full-text query', () => {
    expect(ftsQuery('sam "OR" NEAR(')).toBe('"sam"* "OR"* "NEAR"*');
    expect(ftsQuery('   ')).toBe('');
  });
});
