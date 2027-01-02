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

GitHub's native Copilot code review API is still not available to this account (`ACTOR_INELIGIBLE`, no
Copilot code-review license), so the repository uses GitHub's **official Copilot Code Review plugin**
(`github/copilot-code-review-plugin-dist`, pinned to v0.8.5) through GitHub Copilot CLI in BYOK mode
backed by OpenRouter (the `OPENROUTER` repository secret), using our model
`deepseek/deepseek-v4.1-flash-1017`. No Copilot plan is needed in BYOK mode.

`.github/workflows/copilot-context.yml` runs on non-draft, same-repository pull requests with a
read-only token and references no secret; it uploads the diff and metadata as an artifact.
`.github/workflows/copilot-review.yml` runs on `workflow_run` from the default branch. Its `review`
job checks out the PR head read-only, downloads the context artifact, installs Copilot CLI and the
official Code Review plugin, and runs the plugin's `code-review:main` agent with the BYOK model,
read-only tools and no GitHub token. `.github/copilot-instructions.md` carries the review
expectations. The `post` job runs on a fresh checkout of `main`, re-downloads the trusted
`pr-context` artifact itself, validates the head SHA, and posts the plugin's findings.

The official plugin writes a `<review_findings>` JSON report. `tools/agent/copilot-review-result.mjs`
anchors its findings as inline review comments on changed diff lines (including GitHub suggestion
blocks, falling back to summary notes when an anchor is rejected), and posts an advisory `COMMENT`
review. It does not create follow-up issues itself: out-of-scope findings can be filed with
`board.mjs follow-up` (label `from-review`, board **To-Do** with Work Type and Effort), and
`board.mjs reconcile` syncs any `from-review` issues not yet on the board.

Threat model: the `review` job has no GitHub token, runs with read-only tools (shell/write/url
denied, process spawning disabled), and uploads only the plugin's review text; the privileged
`post` job runs on a fresh checkout, consumes only that review text and the re-downloaded context
artifact, validates the head SHA and pins comments via `commit_id`. Copilot never approves,
requests changes, merges or closes a pull request; the human tests and approves every PR. Draft and
fork pull requests are skipped; a PR with merge conflicts produces no `pull_request` run, so it gets
no review until mergeable. Manual review: dispatch **Copilot Review** with the PR number.

The OpenCode task pipeline keeps its own model (`openrouter/deepseek/deepseek-v4.1-flash-1017` in
`tools/agent/run-next-task.sh`).

## Board view

The Project board is <https://github.com/users/sensocc/projects/1>. GitHub's API cannot set a
view's column field or sort; if the Board view ever loses them, set **Column field = Status** and
**Sort = Effort** in the view options.
