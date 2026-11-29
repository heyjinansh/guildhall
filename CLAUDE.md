# Working on Guildhall

## Commits
- Commit early and often: one small, focused commit per logical change, so any
  change can be reverted on its own with `git revert <sha>`.
- Before each commit, run `npm run typecheck && npm test && npm run validate && npm run build`
  (the build catches Vite-only errors that typecheck misses).
- Push after each commit so the remote always has the latest work.
- Use clear messages: an imperative summary line plus a short "why" in the body.

## Layout
- `src/core`: data model and resolver (no React; also runs in Node)
- `src/runtime`: AgentRuntime adapters (Simulated today)
- `src/ui`: React + SVG views
- `server/`: dev-server API that writes `workforce/*.yaml`
- `workforce/`: the user's own specialists, variants and projects (starts empty)
- `demo/workforce/`: the example workforce shown in Demo mode (simulated runtime)
