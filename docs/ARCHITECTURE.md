# Architecture

## Layers

```
┌───────────────────────────────────────────────────────────────┐
│ UI (React + SVG)                                              │
│  WorldView · ProjectView · Inspector · GuildPanel · Create    │
└───────────────▲───────────────────────────────▲───────────────┘
                │ Workforce graph               │ live state
┌───────────────┴───────────┐     ┌─────────────┴───────────────┐
│ core/                     │     │ state/store.ts              │
│  schema.ts   (zod)        │     │  status per agent, in-flight│
│  workforce.ts (resolver)  │     │  messages, learnings, log   │
│  layout.ts                │     └─────────────▲───────────────┘
└───────────────▲───────────┘                   │ RuntimeEvent
                │ YAML                ┌─────────┴───────────────┐
        workforce/                    │ runtime/ (AgentRuntime) │
        specialists/*.yaml            │  SimulatedRuntime       │
        projects/*.yaml               │  (future) ClaudeRuntime │
                ▲                     └─────────────────────────┘
                │ writes (dev only)
        server/workforceApi.ts  (Vite middleware)
```

### Workforce as code
Definitions live in `workforce/` as YAML, so a workforce can be forked, diffed,
reviewed and shared like any other code. The UI's create flows call a dev-server
API (`server/workforceApi.ts`) that validates input with the same zod schemas
and writes files. Comments in existing files survive edits.

### Resolution
`buildWorkforce()` turns files into a graph:

- each project gets a `generalist` agent;
- each `team` entry clones a specialist, applying the chosen **variant**: voice
  and name override, while instructions and skills are layered on top;
- sub-teams expand recursively (ids like `engineer.safety-engineer`), with
  implicit `tasks`/`reports` channels between lead and member;
- explicit `channels` are validated against the agents that exist.

Problems are collected, not thrown, so the IDE still renders a partly broken
workforce and shows what's wrong.

### Runtime contract
The UI never talks to agents directly. It consumes `RuntimeEvent`s:

| Event | Meaning |
| --- | --- |
| `status` | An agent is idle / thinking / working / talking / blocked |
| `message` | Something travelled along a channel (animated on the map) |
| `learning` | A specialist improved. `variantId: null` means mechanics (shared by every clone); otherwise it applies to that variant only |

To add a real runtime, implement `AgentRuntime` (`start`, `stop`, `subscribe`,
optional `instruct`) and swap it in `src/ui/App.tsx`.

## Real runs (local conductor)

The conductor runs inside the dev server (`server/conductor/`):

- **Detection and preferences:** which provider CLIs are installed; your order in `.guildhall/providers.yaml`.
- **Router:** sends each task to the first available provider. A usage-limit message marks that provider
  exhausted until its reset time (default 1 h) and the task fails over to the next. Usage is recorded in
  `.guildhall/usage.json`. Limit patterns live in `limits.ts` and need checking against real CLI output.
- **Adapters:** run each CLI non-interactively with the prompt as argv (never a shell). Claude Code flags
  are verified; Codex, Cursor and Gemini follow their docs.
- **Vaults:** each project's agents run in `.guildhall/vaults/<project>/`, whose `AGENTS.md`/`CLAUDE.md`
  scope them to that project.
- **Live updates:** progress streams to the browser over Server-Sent Events, and the workforce is served
  from `/api/workforce` and refreshed when files change.

## Agent tools (MCP)

`server/mcp/guildhall-mcp.ts` is an MCP server that each CLI launches for a run. Every run gets a one-off
token, so a tool call is attributed to exactly one project and agent. Tools: `describe_project`,
`list_specialists`, `hire_specialist`, `propose_specialist`, `create_subproject`, `delegate_task`,
`read_vault` (implemented in `actions.ts`).

Guardrails:
- Only generalists hire, propose specialists and create sub-projects.
- Limits from the top-level project: sub-project depth (default 3) and agents per project (default 8).
- A brand-new kind of specialist needs approval.
- Vault access (`src/core/access.ts`): own, ancestors and descendants are allowed; anything else needs approval
  (deny / allow once / always allow). One-time grants are used up on first read. Reads can't leave the vault.
- Every change is written to `workforce/` YAML with `hiredBy`/`hiredAt`, so it can be reviewed and reverted with git.

**Isolation caveat:** vaults are isolation by working directory and instructions. A CLI can still read other
files on disk if its own permissions allow it. Strict isolation needs an OS-level sandbox per vault (roadmap).

## Self-improvement model (planned)
1. After a task, an agent reflects (`reflect-after-task`), or its lead reviews it (`review-by-lead`).
2. The resulting learning is classified as **mechanics** or **voice/context**.
3. Mechanics learnings go to the base specialist; voice learnings go to the variant.
4. Learnings are proposed as diffs to the YAML (or to a `.guildhall/` memory
   store), so a human can approve what the workforce learns.
