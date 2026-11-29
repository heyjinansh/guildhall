#!/bin/sh
# Stop hook: if Claude ends a turn with uncommitted work, send it back to commit
# in small, focused commits (see CLAUDE.md). Runs once per stop (stop_hook_active
# prevents loops), and stays quiet when the tree is clean.
input=$(cat)
case "$input" in *'"stop_hook_active":true'*|*'"stop_hook_active": true'*) exit 0 ;; esac
cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null || exit 0
changes=$(git status --porcelain 2>/dev/null)
[ -z "$changes" ] && exit 0
count=$(printf '%s\n' "$changes" | wc -l | tr -d ' ')
cat <<JSON
{"decision":"block","reason":"There are $count uncommitted change(s). Commit them now as small, focused commits, one per logical change so each can be reverted on its own: run npm run typecheck && npm test && npm run validate && npm run build first, write an imperative summary line plus a short why, then push. If a change is half-done or should not be committed, say so instead."}
JSON
