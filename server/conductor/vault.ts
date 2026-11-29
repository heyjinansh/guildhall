/**
 * Per-project vaults. Every agent in a project runs with its vault as the
 * working directory, and the vault's AGENTS.md / CLAUDE.md (read by Codex,
 * Cursor, Gemini and Claude Code) scope it to that project.
 *
 * This is isolation by convention plus working directory. CLIs can still read
 * other paths on disk if their own permissions allow it; strict isolation needs
 * an OS-level sandbox (see docs/ROADMAP.md).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentInstance, ResolvedProject } from '../../src/core/workforce';

export const vaultDir = (root: string, projectId: string) => path.join(root, '.guildhall', 'vaults', projectId);

function vaultGuide(p: ResolvedProject): string {
  const d = p.def;
  const roster = p.agents.map((a) => `- **${a.name}** (\`${a.id}\`): ${a.role}`).join('\n');
  return `# ${d.name}: project vault

This folder is the private vault for the **${d.name}** project. Everything an
agent needs for this project lives here; nothing else is in scope.

## Rules for every agent
- Work only with information in this vault and what the user gives you.
- Never read, copy or reference files from other projects or vaults.
- If you need information from another project, stop and say so. The user must
  approve every transfer between vaults.
- Keep memory here: write decisions and learnings to \`memory/\` as markdown.
- Never handle payment details or credentials directly; ask the user.

## Summary
${d.summary || '(none)'}

## Specification
${d.spec || '(none yet)'}

## Goals
${d.generalist.goals.map((g) => `- ${g}`).join('\n') || '(none yet)'}

## Team
${roster}
`;
}

/** Create or refresh a project's vault and return its path. */
export async function ensureVault(root: string, project: ResolvedProject): Promise<string> {
  const dir = vaultDir(root, project.def.id);
  await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
  const guide = vaultGuide(project);
  await fs.writeFile(path.join(dir, 'AGENTS.md'), guide);
  await fs.writeFile(path.join(dir, 'CLAUDE.md'), guide);
  return dir;
}

/** The system-level instructions for one agent. */
export function agentInstructions(project: ResolvedProject, agent: AgentInstance, hasTools = false): string {
  const d = project.def;
  const parts = [
    `You are ${agent.name}, ${agent.kind === 'generalist' ? 'the generalist who owns' : `${agent.role} on`} the "${d.name}" project.`,
    `You work inside this project's vault only. Do not use or reveal information from any other project; if you need some, say so and stop so the user can approve the transfer.`,
  ];
  if (agent.kind === 'generalist') {
    parts.push(`You own the project spec and goals (see AGENTS.md) and keep every specialist aligned with them.`);
  }
  if (hasTools && agent.kind === 'generalist') {
    parts.push(
      `You have Guildhall tools. Use describe_project and list_specialists to see what you have. When work needs a specialist, hire_specialist (a replica of an existing specialist, made for this project) and delegate_task to it rather than doing specialist work yourself. If part of the work deserves its own focus, create_subproject. If no existing specialist fits, propose_specialist; the user approves new kinds. Use read_vault for other projects' information; the user approves anything outside this project tree.`,
    );
  } else if (hasTools) {
    parts.push(`You have Guildhall tools: describe_project, delegate_task (to your own sub-team) and read_vault.`);
  }
  if (hasTools) {
    parts.push(
      `Keep shared project data in the project database, not in files: add_task / update_task / list_tasks for to-dos (with priority, owner and due date), save_contact for people, save_note for notes and decisions, and search_project before asking the user something that may already be known. The user sees these as tables.`,
    );
  }
  if (agent.voice) parts.push(`Voice: ${agent.voice}`);
  if (agent.instructions) parts.push(agent.instructions);
  return parts.join('\n\n');
}
