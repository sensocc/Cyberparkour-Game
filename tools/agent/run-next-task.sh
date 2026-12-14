#!/usr/bin/env bash
# Run at most one Cyberparkour task through the OpenCode pipeline.
#
# The board/label state is the durable lock; this file lock stops two local
# runners overlapping. An idle run costs two cheap `gh issue list` calls and
# never touches the Project API.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
LOCK="/tmp/opencode/cyberparkour-pipeline.lock"
LOG="/tmp/opencode/cyberparkour-pipeline.log"
PLAN="/tmp/opencode/cyberparkour-plan.json"
MODEL="openrouter/deepseek/deepseek-v4.1-flash-1017"

mkdir -p /tmp/opencode

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "pipeline: another run holds the lock"
  exit 0
fi

exec > >(tee -a "$LOG") 2>&1

cd "$ROOT"

if [[ "$(git rev-parse --abbrev-ref HEAD)" != "main" ]]; then
  echo "pipeline: main checkout is not on main; skipping"
  exit 0
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "pipeline: main checkout is dirty; skipping"
  exit 0
fi

if ! git fetch origin main --quiet; then
  echo "pipeline: could not fetch origin/main; skipping"
  exit 0
fi
if ! git merge --ff-only origin/main --quiet; then
  echo "pipeline: main cannot fast-forward; skipping"
  exit 0
fi

OPENCODE_BIN="${OPENCODE_BIN:-$(command -v opencode || true)}"
if [[ -z "$OPENCODE_BIN" ]]; then
  OPENCODE_BIN="$HOME/.local/share/mise/installs/opencode/latest/node_modules/.bin/opencode"
fi
if [[ ! -x "$OPENCODE_BIN" ]]; then
  echo "pipeline: opencode binary not found"
  exit 0
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "pipeline: gh is not authenticated"
  exit 0
fi

node "$ROOT/tools/agent/board.mjs" reconcile

node "$ROOT/tools/agent/pick-task.mjs" > "$PLAN"
cat "$PLAN"

ACTION="$(node -e 'const p=require(process.argv[1]); console.log(p.action)' "$PLAN")"
if [[ "$ACTION" == "error" ]]; then
  REASON="$(node -e 'const p=require(process.argv[1]); console.log(p.reason)' "$PLAN")"
  echo "pipeline: picker error: $REASON"
  exit 1
fi
if [[ "$ACTION" != "take" ]]; then
  REASON="$(node -e 'const p=require(process.argv[1]); console.log(p.reason)' "$PLAN")"
  echo "pipeline: idle: $REASON"
  exit 0
fi

WORKTREE="$(node -e 'const p=require(process.argv[1]); console.log(p.worktree)' "$PLAN")"
NUMBER="$(node -e 'const p=require(process.argv[1]); console.log(p.issue.number)' "$PLAN")"
TITLE="$(node -e 'const p=require(process.argv[1]); console.log(p.issue.title)' "$PLAN")"

if [[ -z "$WORKTREE" ]]; then
  echo "pipeline: picker returned no worktree name"
  exit 1
fi

echo "pipeline: taking #$NUMBER $TITLE in worktree $WORKTREE"

PROMPT="The picker returned this plan:

$(cat "$PLAN")

Follow the task-pipeline instructions. Start only this task and do not pick another."

"$OPENCODE_BIN" run \
  --standalone \
  --auto \
  --archived \
  --worktree="$WORKTREE" \
  --title "task-$NUMBER" \
  --agent task-pipeline \
  --model "$MODEL" \
  "$PROMPT"

echo "pipeline: run finished for #$NUMBER"
