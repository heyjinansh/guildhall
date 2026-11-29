/**
 * Database tools for agents: shared, structured project data instead of loose
 * files. Scope follows the vault rules: an agent reads its own project, its
 * parents and its sub-projects, and writes to its own project and sub-projects.
 */
import { relation } from '../../src/core/access';
import type { Workforce } from '../../src/core/workforce';
import type { ActionResult, Identity } from '../conductor/actions';
import type { ToolDef } from '../mcp/tools';
import { GuildDb, NOTE_KINDS, TASK_STATUSES } from './db';

const str = (description: string) => ({ type: 'string', description });

export const DATA_TOOLS: ToolDef[] = [
  {
    name: 'add_task',
    description: 'Add a to-do to the project’s task list (the shared, searchable list the user sees). Use this rather than writing to-dos in files.',
    inputSchema: {
      type: 'object',
      properties: {
        title: str('Short, actionable title'),
        details: str('Context, links, what done looks like'),
        priority: { type: 'number', description: '1 urgent · 2 high · 3 normal · 4 low' },
        owner: str('Who should do it: an agent id in this project, or "user"'),
        due: str('Due date, YYYY-MM-DD'),
        source: str('Where it came from, e.g. an email or message id'),
        project: str('Project id, if not your own (a sub-project)'),
      },
      required: ['title'],
    },
  },
  {
    name: 'update_task',
    description: `Change a task: status (${TASK_STATUSES.join(', ')}), priority, owner, due date, title or details.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: str('Task id'),
        status: { type: 'string', enum: [...TASK_STATUSES] },
        priority: { type: 'number' },
        owner: str('Agent id or "user"'),
        due: str('YYYY-MM-DD'),
        title: str('New title'),
        details: str('New details'),
      },
      required: ['id'],
    },
  },
  {
    name: 'list_tasks',
    description: 'The project’s open tasks (most urgent first), including parent and sub-projects you can see.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: [...TASK_STATUSES] }, owner: str('Only tasks for this owner'), include_done: { type: 'boolean' } },
    },
  },
  {
    name: 'save_contact',
    description: 'Save or update a person in the project’s contacts (matched by email).',
    inputSchema: {
      type: 'object',
      properties: { name: str('Full name'), email: str('Email'), phone: str('Phone'), organization: str('Company or organisation'), notes: str('What to remember about them'), tags: str('Comma-separated tags') },
      required: ['name'],
    },
  },
  {
    name: 'list_contacts',
    description: 'People in the project’s contacts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'save_note',
    description: 'Record a note, a decision, or a fact worth keeping, in the project’s shared notes.',
    inputSchema: {
      type: 'object',
      properties: { title: str('One line'), body: str('Markdown'), kind: { type: 'string', enum: [...NOTE_KINDS] }, tags: str('Comma-separated tags') },
      required: ['title'],
    },
  },
  {
    name: 'search_project',
    description: 'Search the project’s tasks, contacts, notes and conversations. Do this before asking the user something that may already be known.',
    inputSchema: { type: 'object', properties: { query: str('Words to look for') }, required: ['query'] },
  },
];

export const DATA_TOOL_NAMES = new Set(DATA_TOOLS.map((t) => t.name));

/** Projects an agent may read (own, parents, sub-projects) and write (own, sub-projects). */
export function dataScope(wf: Workforce, projectId: string) {
  const read: string[] = [];
  const write: string[] = [];
  for (const p of wf.projects) {
    const rel = relation(wf, projectId, p.def.id);
    if (rel === 'unrelated') continue;
    read.push(p.def.id);
    if (rel !== 'ancestor') write.push(p.def.id);
  }
  return { read, write };
}

export function runDataTool(db: GuildDb, wf: Workforce, who: Identity, name: string, a: Record<string, unknown>): ActionResult {
  const me = `${who.projectId}/${who.agentId}`;
  const scope = dataScope(wf, who.projectId);
  const s = (k: string) => (typeof a[k] === 'string' && a[k] !== '' ? (a[k] as string) : undefined);
  const target = s('project') ?? who.projectId;
  if (!scope.write.includes(target) && ['add_task'].includes(name)) return { ok: false, message: `You can only add tasks to your own project or its sub-projects.` };
  try {
    switch (name) {
      case 'add_task': {
        const t = db.addTask({ projectId: target, title: s('title') ?? '', details: s('details'), priority: Number(a.priority) || 3, owner: s('owner') ?? null, due: s('due') ?? null, source: s('source') ?? null, createdBy: me });
        return { ok: true, message: `Task ${t.id} added: ${t.title}`, data: t };
      }
      case 'update_task': {
        const t = db.getTask(s('id') ?? '');
        if (!t || !scope.write.includes(t.projectId)) return { ok: false, message: `No task ${s('id')} in a project you can change.` };
        const u = db.updateTask(t.id, {
          status: s('status') as never,
          priority: a.priority === undefined ? undefined : Number(a.priority),
          owner: s('owner'),
          due: s('due'),
          title: s('title'),
          details: s('details'),
        });
        return { ok: true, message: `Task ${u.id} is now ${u.status} (priority ${u.priority})`, data: u };
      }
      case 'list_tasks': {
        const list = db.tasks(scope.read, { status: s('status'), owner: s('owner'), includeDone: a.include_done === true });
        return { ok: true, message: `${list.length} task(s)`, data: list.map(({ id, projectId, title, status, priority, owner, due }) => ({ id, projectId, title, status, priority, owner, due })) };
      }
      case 'save_contact': {
        const c = db.saveContact({ projectId: who.projectId, name: s('name') ?? '', email: s('email'), phone: s('phone'), organization: s('organization'), notes: s('notes'), tags: s('tags'), createdBy: me });
        return { ok: true, message: `Saved contact ${c.name}`, data: c };
      }
      case 'list_contacts': {
        const list = db.contacts(scope.read);
        return { ok: true, message: `${list.length} contact(s)`, data: list.map(({ id, name, email, phone, organization, notes }) => ({ id, name, email, phone, organization, notes })) };
      }
      case 'save_note': {
        const n = db.addNote({ projectId: who.projectId, title: s('title') ?? '', body: s('body'), kind: (s('kind') as never) ?? 'note', tags: s('tags'), createdBy: me });
        return { ok: true, message: `Saved ${n.kind}: ${n.title}`, data: { id: n.id } };
      }
      case 'search_project': {
        const hits = db.search(s('query') ?? '', scope.read);
        return { ok: true, message: `${hits.length} result(s)`, data: hits };
      }
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  return { ok: false, message: `unknown tool ${name}` };
}
