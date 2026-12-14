# Cyberparkour task pipeline

One task at a time, from the GitHub Project board to a reviewed pull request.

The pipeline is an OpenCode primary agent (`task-pipeline`). It runs in a fresh git worktree,
plans with an `explore` subagent, implements with a `general` subagent, reviews the diff with a
second `explore` subagent, runs the project checks, and opens a PR. It never merges its own PR.

## The only way to arm it

Add the **`agent-ready`** label to an open issue that is on the board in **To-Do**:

```bash
gh issue edit 10 --add-label agent-ready
```

The next run picks at most one such issue, in board effort order (`S` → `M` → `L` → `XL`). Without
the label the pipeline is idle and costs two cheap `gh issue list` calls.

Labels used:

| Label | Meaning |
| --- | --- |
| `agent-ready` | Eligible for the pipeline. Remove it to stop the task being picked. |
| `agent-running` | The pipeline holds the lock and is working. Added and removed by `board.mjs`. |
| `needs-review` | A PR is open and waiting for the human. |
| `needs-human` | The pipeline released the task; read the issue comment before removing this and retrying. |

## One task at once

The pipeline refuses to start when any of these is true:

- an open issue has `agent-running`;
- an open PR has a head branch starting with `agent/`;
- any board card is **In Progress**.

The local runner also holds a `flock` on `/tmp/opencode/cyberparkour-pipeline.lock`, so two runs
cannot overlap even if the scheduler fires twice.

## Running it

Automatic: the local OpenCode automation `cyberparkour-task-pipeline` runs
`tools/agent/run-next-task.sh` every 30 minutes.

Manual:

```bash
npm run agent:pick    # print what would be picked; changes nothing
npm run agent:next    # run the full pipeline once
```

The runner only works from a clean `main` that can fast-forward to `origin/main`.

## What happens to a task

1. `pick-task.mjs` returns one issue, a branch (`agent/<n>-<slug>`) and a worktree name.
2. `opencode run --worktree` creates the worktree under
   `~/.local/share/opencode/worktree/<session>/<name>` and starts `task-pipeline` there.
3. `board.mjs start` adds `agent-running` and moves the card to In Progress.
4. The agent plans, implements, reviews and runs:
   `npm ci`, `npm ci --prefix server`, `npm run ci`,
   `npm run typecheck --prefix server`, `npm test --prefix server`.
5. The agent commits, pushes, opens a PR with `Closes #<n>`, and links it on the issue.
6. `board.mjs pr` removes `agent-running` and adds `needs-review`. The card stays In Progress
   until the human merges the PR.

On failure the agent runs `board.mjs release`, which returns the card to To-Do, removes
`agent-running`, adds `needs-human`, and comments what a human should do. The worktree is left in
place for inspection.

## After the human merges

The next run's `board.mjs reconcile` sees the closed issue still carrying `agent-running`, moves
the card to Done, removes the labels, and comments. Then the next task can be picked.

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

## Pull-request review

`.github/workflows/opencode.yml` runs the `pr-review` agent on every non-draft PR and posts its
verdict as a review comment. It uses the repository `OPENROUTER` secret and the Actions
`GITHUB_TOKEN`; no OpenCode GitHub App is required.

## Board view

The Project board is <https://github.com/users/sensocc/projects/1>. GitHub's API cannot set a
view's column field or sort; if the Board view ever loses them, set **Column field = Status** and
**Sort = Effort** in the view options.
