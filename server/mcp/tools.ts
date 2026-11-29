/** The Guildhall tools agents see over MCP. JSON Schema, so no zod version coupling with the SDK. */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
}

const str = (description: string) => ({ type: 'string', description });

export const GUILDHALL_TOOLS: ToolDef[] = [
  {
    name: 'describe_project',
    description: 'Your project: its team, sub-projects, parent, and limits.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_specialists',
    description: 'Specialists you can hire: the user\'s own and the starter library (with variants).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hire_specialist',
    description:
      'Generalists only. Hire a replica of an existing specialist into your project, made for this project. Prefer this over doing specialist work yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        template: str('Specialist id from list_specialists'),
        variant: str('Optional variant id, e.g. "work" or "personal"'),
        as: str('Optional id for the hire in this project'),
        notes: str('Project-specific instructions for this hire'),
      },
      required: ['template'],
    },
  },
  {
    name: 'propose_specialist',
    description: 'Generalists only. Propose a brand-new kind of specialist. The user must approve it before it exists.',
    inputSchema: {
      type: 'object',
      properties: {
        id: str('kebab-case id'),
        name: str('Display name'),
        role: str('One-line job description'),
        skills: { type: 'array', items: { type: 'string' } },
        instructions: str('How it should work'),
        voice: str('Tone of voice, if it writes for people'),
        reason: str('Why the project needs it'),
      },
      required: ['name', 'role', 'reason'],
    },
  },
  {
    name: 'create_subproject',
    description: 'Generalists only. Spin up a sub-project with its own generalist when part of the work deserves its own focus.',
    inputSchema: {
      type: 'object',
      properties: {
        name: str('Sub-project name'),
        summary: str('One line'),
        spec: str('Markdown spec: scope, constraints, budget, timeline'),
        goals: { type: 'array', items: { type: 'string' } },
        generalistName: str('Name for its generalist'),
      },
      required: ['name'],
    },
  },
  {
    name: 'delegate_task',
    description:
      'Give a task to an agent in your project (generalists), to your own sub-team (specialists), or to the generalist of one of your direct sub-projects (pass project).',
    inputSchema: {
      type: 'object',
      properties: { agent: str('Agent id, e.g. "financier" or "generalist"'), prompt: str('The task'), project: str('Sub-project id, when delegating to its generalist') },
      required: ['agent', 'prompt'],
    },
  },
  {
    name: 'read_vault',
    description:
      'Read a file from a project vault. Your own, parent and sub-project vaults are allowed; anything else asks the user first.',
    inputSchema: {
      type: 'object',
      properties: { project: str('Project id'), path: str('Path inside the vault (default AGENTS.md); a folder lists files'), reason: str('Why you need it (shown to the user)') },
      required: ['project'],
    },
  },
];
