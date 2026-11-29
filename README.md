# 🏛️ Guildhall

**A visual, game-style IDE for running a workforce of AI agents.**

Instead of juggling chat windows, you see your work as a world map. Each
project is an island, and the agents on it work, talk, pass budgets and
context to each other, and get better over time.

> Status: early, local-first. The **Demo** runs on simulated agents. **My
> workforce** runs real agents through the AI tools you already use (Claude
> Code, Codex, Cursor, Gemini CLIs), switching tools when one runs out of usage.
> See the [Roadmap](docs/ROADMAP.md).

## Concepts

| Concept | What it is |
| --- | --- |
| **Specialist** | A reusable, skill-based agent template (engineer, financier, drafter…). It can lead a **sub-team** of other specialists. Specialists **self-improve**: learnings accrue on the template, so every clone benefits. |
| **Variant** | A version of a specialist with the same mechanics but a different voice or context. For example, `drafter` → `personal` and `work`. Mechanics learnings are shared across variants; voice learnings stay with the variant. |
| **Project** | Something you are working on, owned by one **generalist** that holds the domain knowledge and the project **spec**. |
| **Clone** | A specialist (or variant) placed into a project. The same specialist can work in many projects at once. |
| **Channel** | A typed link between two agents: `context`, `tasks`, `reports`, `budget`, `costs`, `priorities`, `updates`. Channels are drawn on the map, and messages fly along them. |
| **Sub-project** | A project inside a project, run by its own generalist. Generalists can create them, within limits you set. |
| **Hire** | A generalist can hire a replica of an existing specialist into its project: the specialist is the job description, the replica is the person hired into it. |
| **Vault** | Each project's private folder of context and memory. A project can read its own, its parent's and its sub-projects' vaults; anything else needs your approval. |
| **Persona** | Which side of your life a project tree belongs to (e.g. 💼 Work, 🏠 Personal), shown as a badge everywhere. |
| **Chief of Staff** | A built-in specialist: describe a goal and it proposes the generalist and specialists you need. |

### Example: designing a bridge

```
                 🌉 Bridge Lead (generalist: knows *this* bridge)
          context ↙        ↓ context          ↘ priorities
   🏗️ Lead Engineer   💰 Financier  ⇄ budget/costs ⇄  📣 Marketing
     ├─ 🦺 Safety         ↑ costs
     ├─ 📐 Design         │
     └─ 🧮 Costing ───────┘
```

This exact workforce ships as the **Demo** ([`demo/workforce/`](demo/workforce)), alongside a second
project that reuses the same specialists and a **Personal Life** project that
uses the `personal` variant of the drafter.

## Quick start

```bash
git clone <your-fork-url> guildhall && cd guildhall
npm install
npm run dev        # → http://localhost:5173
```

Requires Node 20+.

- **Demo:** an example workforce with simulated agents, so you can see how everything works before connecting anything.
- **My workforce:** your own specialists and projects, stored in `workforce/` (starts empty).
- **World view:** all projects. Click one to enter it.
- **Project view:** the generalist sits in the middle, specialists ring around it, and sub-teams fan out. Drag to pan, scroll to zoom, click an agent to inspect it.
- **＋ Create:** ask the Chief of Staff, or add a specialist, a variant, or a project by hand. This writes YAML into `workforce/`, and the map updates.
- **⚡ AI tools:** see which CLIs are installed and set your preference order.
- **🔔 Approvals:** decide on anything agents asked for that crosses vaults or creates a new kind of specialist.

To use real agents, install and sign into at least one of: [Claude Code](https://code.claude.com/docs), [Codex CLI](https://github.com/openai/codex), [Cursor CLI](https://cursor.com/cli), [Gemini CLI](https://github.com/google-gemini/gemini-cli). Guildhall never handles your credentials; each tool signs in on its own. Check each provider's terms for automated use.

**New here? Read [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)**: run it, make agents, connect Gmail and a Telegram bot.

## Set up your own workforce

Your workforce is just YAML in `workforce/` (empty in a fresh fork; the demo
lives separately in `demo/workforce/`). Add files in the UI or by hand:

```yaml
# workforce/specialists/drafter.yaml
id: drafter
name: Drafter
role: Writes messages, emails and posts
emoji: ✍️
skills: [drafting, summarising]
instructions: Produce a draft plus a one-line summary of intent.
variants:
  - { id: work,     voice: "Professional, lead with the ask" }
  - { id: personal, voice: "Warm and casual, first names" }
```

```yaml
# workforce/projects/my-project.yaml
id: my-project
name: My Project
spec: |
  What we're building, constraints, budget…
generalist:
  name: Project Lead
  goals: [Ship v1]
  knowledge: [docs/my-project/brief.md]
team:
  - { template: drafter, variant: work, as: comms }
channels:
  - { from: generalist, to: comms, carries: priorities }
```

Check your files without starting the app:

```bash
npm run validate
```

Full field reference: [`src/core/schema.ts`](src/core/schema.ts).

## Scripts

| Command | |
| --- | --- |
| `npm run dev` | Start the IDE with the file-writing workforce API |
| `npm run validate` | Validate `workforce/` and `demo/workforce/` |
| `npm test` | Unit tests |
| `npm run build` | Typecheck and build a static bundle (read-only, no create API) |

## How it fits together

```
workforce/*.yaml ──► core (schema, resolver, access rules) ──► UI (world / project / inspector)
                                                                 ▲ events (SSE)
local conductor (dev server) ── router ── CLI adapters ──────────┘
   │  approvals · usage ledger · vaults        │
   └──── Guildhall MCP server ◄── agents call hire / delegate / sub-project / read_vault
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [MIT](LICENSE).
