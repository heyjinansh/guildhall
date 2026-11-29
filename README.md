# 🏛️ Guildhall

**A visual, game-style IDE for running a workforce of AI agents.**

Instead of juggling chat windows, you see your work as a world map. Each
project is an island, and the agents on it work, talk, pass budgets and
context to each other, and get better over time.

> Status: early scaffold. The visual IDE, workforce model and create flows work.
> Agents are driven by a **simulated runtime** until real runtime adapters land
> (see [Roadmap](docs/ROADMAP.md)).

## Concepts

| Concept | What it is |
| --- | --- |
| **Specialist** | A reusable, skill-based agent template (engineer, financier, drafter…). It can lead a **sub-team** of other specialists. Specialists **self-improve**: learnings accrue on the template, so every clone benefits. |
| **Variant** | A version of a specialist with the same mechanics but a different voice or context. For example, `drafter` → `personal` and `work`. Mechanics learnings are shared across variants; voice learnings stay with the variant. |
| **Project** | Something you are working on, owned by one **generalist** that holds the domain knowledge and the project **spec**. |
| **Clone** | A specialist (or variant) placed into a project. The same specialist can work in many projects at once. |
| **Channel** | A typed link between two agents: `context`, `tasks`, `reports`, `budget`, `costs`, `priorities`, `updates`. Channels are drawn on the map, and messages fly along them. |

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
- **＋ Create:** add a specialist, a variant of a specialist, or a project with its generalist and spec. In dev mode this writes YAML into `workforce/`, and the map reloads.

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
workforce/*.yaml ──► core (schema + resolver) ──► UI (world / project / inspector)
                                                     ▲
                       AgentRuntime adapter ─events──┘   (Simulated today; Claude Agent SDK next)
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details. To plug in real
agents, implement the `AgentRuntime` interface in
[`src/runtime/types.ts`](src/runtime/types.ts).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [MIT](LICENSE).
