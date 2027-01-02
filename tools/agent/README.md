# Cyberparkour task pipeline

One task at a time, from the GitHub Project board to a reviewed pull request.

The pipeline is an OpenCode primary agent (`task-pipeline`). It runs in a fresh git worktree,
plans with an `explore` subagent, implements with a `general` subagent, reviews the diff with a
second `explore` subagent, runs the project checks, and opens a PR. It never merges its own PR.

## The board is the queue

| Column | Meaning |
| --- | --- |
| **To-Do** | Inbox: an issue exists but has not been groomed. |
| **Ready to be Taken** | Groomed: a precise description and Acceptance Criteria checkboxes. The pipeline picks from here. |
| **In Progress** | The pipeline holds the lock and is working. |
| **Review** | Technically done, checked and reviewed; the PR is open and waiting only for human approval. |
| **Done** | Merged/closed. |

Only cards in **Ready to be Taken** are eligible. Blocking labels keep a card out of the queue:
`agent-running`, `needs-human`, `blocked`, `wontfix`, `duplicate`. Dependencies must be recorded as
GitHub issue relationships (`blocked by` / `blocking`, see `gh issue edit <n> --add-blocked-by`) or
with the `blocked` label, not only in the card body: the picker skips a card while any issue in its
`blocked by` relationship is still open and reports the blocking card in its skip/wait reason.

One-time setup (already done for this repository; safe to rerun):

```bash
node tools/agent/board.mjs labels
```

## One task at once

The pipeline refuses to start when any of these is true:

- an open issue has `agent-running`;
- an open PR has a head branch starting with `agent/`;
- any board card is **In Progress** or **Review**.

The local runner also holds a `flock` on `/tmp/opencode/cyberparkour-pipeline.lock`, so two runs
cannot overlap even if the scheduler fires twice.

## Running it

Automatic: the local OpenCode automation `cyberparkour-task-pipeline` runs
`tools/agent/run-next-task.sh` every 30 minutes.

Manual:

```bash
npm run agent:pick    # print what would be picked; changes nothing
npm run agent:next    # run the full pipeline once
npm run agent:labels  # create/update the pipeline labels
```

The runner only works from a clean `main` that can fast-forward to `origin/main`. The local `gh`
session needs the `project` scope (`gh auth refresh -s project,read:project`), because the picker
reads the Project board.

## What happens to a task

1. `pick-task.mjs` returns one **Ready to be Taken** issue, a branch (`agent/<n>-<slug>`) and a
   worktree name.
2. `opencode run --worktree` creates the worktree under
   `~/.local/share/opencode/worktree/<session>/<name>` and starts `task-pipeline` there.
3. `board.mjs start` adds `agent-running` and moves the card to **In Progress**.
4. The agent plans, implements, reviews and runs:
   `npm ci`, `npm ci --prefix server`, `npm run ci`,
   `npm run typecheck --prefix server`, `npm test --prefix server`.
5. Any out-of-scope finding is filed with `board.mjs follow-up` as an issue on the board in To-Do
   with Work Type and Effort set.
6. The agent commits, pushes, opens a PR with `Closes #<n>`, and links it on the issue.
7. `board.mjs pr` adds `needs-review` and moves the card to **Review**. It deliberately **retains**
   `agent-running` as the lock until the issue closes, so a later run can reconcile it.

On failure the agent runs `board.mjs release`, which adds `needs-human`, removes `agent-running`,
returns the card to **Ready to be Taken**, and comments what a human should do. The worktree is
left in place for inspection.

## After the human merges

The next run's `board.mjs reconcile` looks for closed issues carrying `agent-running` or
`needs-review`, moves their cards to **Done**, removes the labels, and comments. Then the next
task can be picked.

If a PR is closed without merging, the issue stays open with `agent-running`; release it by hand:

```bash
node tools/agent/board.mjs release 10 "PR closed without merge"
```

## Worktrees

Worktrees live outside the repository under `~/.local/share/opencode/worktree/`. They are detached
until the agent creates the task branch. Removing them is a manual cleanup:

```bash
git worktree list
# then: tools.opencode.worktree_remove or `git worktree remove <path>`
```

## Pull-request review: GitHub Copilot Code Review

The repository uses GitHub's native **Copilot Code Review** as its automatic reviewer. The account
has Copilot code review available; the former hand-built Copilot CLI/BYOK workflow, prompt and
result parser have been removed. `.github/copilot-instructions.md` carries the review expectations
for native Copilot.

`.github/workflows/copilot-review.yml` runs on non-draft, same-repository pull requests opened,
reopened, marked ready or pushed to (and can be dispatched manually with a PR number). It calls
the GraphQL `requestCopilotCodeReview` mutation with the pull request's node id; an existing
pending request (`REQUEST_CONFLICT`) is treated as success. Copilot itself posts its review
comments and suggestions — the workflow does not read, parse or post model output. Draft and fork
pull requests are skipped.

Copilot's findings are advisory: it never approves, requests changes, merges or closes a pull
request; the human tests and approves every PR. Out-of-scope findings can be filed with
`board.mjs follow-up` (label `from-review`, board **To-Do** with Work Type and Effort);
`board.mjs reconcile` syncs any `from-review` issues not yet on the board. The cap rule for the
board listing still applies: if the 1,000-item cap is reached, picker and reconcile idle safely
until Done cards are archived or the cap is raised.

The OpenCode task pipeline keeps its own model (`openrouter/deepseek/deepseek-v4.1-flash-1017` in
`tools/agent/run-next-task.sh`); native Copilot Code Review is managed by GitHub.

## Board view

The Project board is <https://github.com/users/sensocc/projects/1>. GitHub's API cannot set a
view's column field or sort; if the Board view ever loses them, set **Column field = Status** and
**Sort = Effort** in the view options.
