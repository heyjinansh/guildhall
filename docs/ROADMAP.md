# Roadmap

## v0.1 — Visual scaffold ✅
- [x] Workforce-as-code: specialists, variants, projects, channels (YAML + zod)
- [x] World view (projects) and project view (agents, sub-teams, channels)
- [x] Inspector: goals, spec, voice, skills, learnings, channels, activity
- [x] Create specialists, variants and projects from the UI
- [x] Simulated runtime so the map is alive with zero setup

## v0.2 — Real agents
- [ ] `ClaudeRuntime` adapter built on the Claude Agent SDK, run in a local backend process
- [ ] Per-agent conversation and tool-call transcript in the inspector
- [ ] Send instructions to any agent; human approval gates on outgoing actions
- [ ] Persist live state across reloads

## v0.3 — Self-improvement
- [ ] Post-task reflection and lead review
- [ ] Learnings proposed as reviewable diffs; mechanics vs voice routing
- [ ] Per-specialist performance history

## v0.4 — Spawning and scale
- [ ] Agents spawn temporary clones for parallel work (shown as units appearing on the map)
- [ ] Edit channels by dragging between agents
- [ ] Budgets as first-class resources that flow between agents
- [ ] Sprite and theme packs
