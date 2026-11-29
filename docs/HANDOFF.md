# Handoff: where Guildhall stands

Context for a new Claude Code session picking up this project. Read this and
`CLAUDE.md` first; the code and `docs/ARCHITECTURE.md` have the details.

## Decisions already made (don't re-ask)
- **Local-first.** Guildhall runs on the user's machine and drives the official AI CLIs they're
  signed into (Claude Code, Codex, Cursor, Gemini). A hosted website is deferred; if built, it
  would be a website plus a local runner (see `docs/ROADMAP.md`).
- **Demo vs My workforce.** `demo/workforce/` is simulated; `workforce/` is the user's real one.
- **Sub-projects and hiring:** generalists may hire replicas of existing specialists and create
  sub-projects on their own, within limits (3 levels deep, 8 agents per project). A brand-new
  kind of specialist needs the user's approval.
- **Vault rules:** a project can read its own, its parent's and its sub-projects' vaults.
  Anything else (siblings, other personas like Work vs Personal) needs approval: deny, allow
  once, or always allow.
- **Commit style:** small commits, run all checks, push after each (see `CLAUDE.md`).

## Recently fixed
- An AI tool's failures were misread as "out of usage" (the sign-in patterns matched anywhere in
  the output). Now only the end of the output is checked; errors quote the tool's own message;
  ⚡ AI tools has **Test** and **Reset**. The user hit this on their machine; confirm it's fixed
  by pressing Test on each installed tool.

## Next up (agreed direction, in order)
1. **Move user data out of the app folder** to its own data folder (e.g. `~/Guildhall/`:
   workforce, vaults, approvals, usage), configurable via an env var such as `GUILDHALL_HOME`, so
   updates never touch user data and a dev copy can run beside the real one on another port.
2. **Persistent task queue on disk**, so a server restart never loses a task.
3. **Agent runs that survive engine restarts** (detached processes logging into the vault; the
   engine reattaches), plus "update when idle".
4. **Desktop app with auto-update** (Electron likely, since the conductor is Node).

## Open tasks
- Voice input: local speech-to-text. Research done: transformers.js in the browser (Moonshine or
  Whisper, MIT) as the default; sherpa-onnx on the Node side as the fallback; a global
  push-to-talk hotkey needs the desktop app.
- Sensitive capabilities (e.g. payments) owned by one project, with explicit grants for others;
  secrets never placed in prompts.
- OS-level sandbox per vault (isolation is currently by working directory and instructions).
- Verify Codex / Cursor / Gemini flags and real usage-limit messages on a real machine.
