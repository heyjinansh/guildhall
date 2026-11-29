# Roadmap

## v0.1 — Visual scaffold ✅
- [x] Workforce-as-code: specialists, variants, projects, channels (YAML + zod)
- [x] World view (projects) and project view (agents, sub-teams, channels)
- [x] Inspector: goals, spec, voice, skills, learnings, channels, activity
- [x] Create specialists, variants and projects from the UI
- [x] Simulated runtime so the map is alive with zero setup

## v0.1.1 — Demo vs your workforce ✅
- [x] Example workforce moved to `demo/` and run as a clearly labelled, simulated Demo
- [x] Guided demo tour
- [x] `workforce/` starts empty for new users

## v0.2 — Real agents, local-first ✅
Guildhall runs on your machine and drives the official AI CLIs you are
already signed into (Claude Code, Codex, Cursor, Gemini).
- [x] Local conductor: detect installed CLIs
- [x] Provider preference order (global and per specialist)
- [x] Router + usage ledger: fail over when a provider hits its limit
- [x] First-run setup, with the Chief of Staff planning your first project
- [x] CLI adapters with live output streamed to the map
- [ ] Verify Codex / Cursor / Gemini flags and real limit messages on a real machine
- [ ] Detect whether each CLI is signed in

## v0.3 — Teams that organise themselves ✅ (first cut)
- [x] Sub-projects with their own generalists; personas (Work / Personal)
- [x] Generalists hire replicas of existing specialists and delegate tasks (MCP tools)
- [x] Vault access rules and an approvals inbox (deny / once / always)
- [x] Limits: sub-project depth and agents per project
- [ ] Sensitive capabilities (e.g. payments) owned by one project, with explicit grants for others;
      secrets held by Guildhall and never placed in prompts
- [ ] OS-level sandbox per vault for strict isolation
- [ ] Revoke standing grants from the UI; edit limits from the UI
- [ ] Voice input (local speech-to-text; see research notes in the session)
- [ ] Per-agent conversation and tool-call transcript in the inspector
- [ ] Send instructions to any agent; human approval gates on outgoing actions
- [ ] Persist live state across reloads

## Later — Hosted version (decision deferred)
A website you can use from any device, with cloud storage such as Google Drive
for context and memory, and agents running in the cloud on users' own API keys.
Personal subscriptions can't be used directly by a hosted service, so the
idea is an optional **local runner**: a small app on your own computer that
connects to the website and runs the official CLIs under your own login (like
GitHub's self-hosted runners), subject to each provider's terms. Hosting
(e.g. Vercel + Postgres) to be decided.

## v0.4 — Self-improvement
- [ ] Post-task reflection and lead review
- [ ] Learnings proposed as reviewable diffs; mechanics vs voice routing
- [ ] Per-specialist performance history

## v0.5 — Scale
- [ ] Edit channels by dragging between agents
- [ ] Budgets as first-class resources that flow between agents
- [ ] Sprite and theme packs
