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

## Pull-request review: GitHub Copilot, inline comments and follow-ups

GitHub's native Copilot code review API is not available to this account (`ACTOR_INELIGIBLE` — no
Copilot code-review license), so the repository uses GitHub's **Copilot CLI** in BYOK mode backed
by OpenRouter (the `OPENROUTER` repository secret) as the automatic reviewer. No Copilot plan is
needed in BYOK mode.

`.github/workflows/copilot-context.yml`'s committed definition runs on `pull_request` with a
read-only token and references no secret. It uploads the diff and metadata as an artifact and is
gated to non-draft, same-repository PRs. `.github/workflows/copilot-review.yml` runs on
`workflow_run` from the default branch; its `review` job runs `copilot -p "$(cat
.github/copilot-review-prompt.md)"` (built-in `/review` agent) with read-only tools, no GitHub
token and `COPILOT_ALLOW_PROCESS_SPAWN=0`, and uploads only `review.md`. `.github/copilot-instructions.md`
carries the review expectations. The `post` job runs on a fresh checkout of `main`, re-downloads
the trusted `pr-context` artifact itself, validates the head SHA, and posts the review.

Copilot returns a JSON object. `tools/agent/review-result.mjs`:

- posts a review whose findings are **inline comments on the changed diff lines**, including GitHub
  ` ```suggestion ` blocks from Copilot's body text (findings not on a changed line, or missing a
  line number, fall back to the review summary; if GitHub rejects the anchors, all comments fall
  back to the body with a warning);
- turns valid out-of-scope findings (`follow_ups`, capped at 3 per run) into GitHub issues labelled
  `from-review` and adds them to the board in **To-Do** with Work Type and Effort set. Duplicate
  normalized titles are skipped and listed in the review summary; created follow-ups are listed
  there too. CI may lack Projects v2 permission; if the board add fails, the issue is still created
  and `board.mjs reconcile` adds it on the next run (the reconcile sync skips if the board listing
  hits its 1,000-item cap rather than risk resetting an existing card).
- falls back to posting the raw text with a `::warning::` if the model output is not valid JSON or
  has no reviewer fields.

Threat model: `issues: write` is granted to the privileged `post` job, and the reviewer's inputs
(diff, PR body) are PR-authored data. The `review` job has no GitHub token, limits Copilot to the
`read` tool, denies shell/write/url and disables process spawning; the privileged `post` job runs
on a fresh checkout, consumes only `review.md` from the review job and re-downloads the context
artifact itself, validates the head SHA and pins comments via `commit_id`. A prompt injection could
still propose follow-ups; the blast radius is limited to at most three valid issues per run,
normalized-title dedupe, `from-review` label, board **To-Do** only (the autonomous pipeline does
not pick from To-Do), and same-repository PRs for automatic runs only (a maintainer may manually
dispatch a review for any PR). Review this grant if the workflow ever opens to fork PRs
automatically.

The bot always posts `event: COMMENT` (advisory); it never approves, requests changes on the
GitHub review state, or merges — the human tests and approves every PR.

GitHub injects repository secrets into `pull_request` runs from same-repository branches, so the
committed context definition must keep referencing none. A PR with merge conflicts produces no
`pull_request` run, so it gets no review until it is mergeable. Manual review: dispatch **Copilot
Review** with the PR number. If the board listing hits the 1,000-item cap the picker and reconcile
idle safely until Done cards are archived or the cap is raised — the wait message says so.

## Board view

The Project board is <https://github.com/users/sensocc/projects/1>. GitHub's API cannot set a
view's column field or sort; if the Board view ever loses them, set **Column field = Status** and
**Sort = Effort** in the view options.
