# Contributing

1. `npm install && npm run dev`
2. Keep the core (`src/core`) free of React so it can run in Node, tests and future backends.
3. New runtime? Implement `AgentRuntime` in `src/runtime/` without touching the UI.
4. Before opening a PR, run `npm run typecheck && npm test && npm run validate`.
