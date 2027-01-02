# Standing instructions — Cyberparkour

Rules that apply to **every** task in this repository, not just the one in flight.

## 1. Keep the GitHub Project board current — this is not optional

The board is the single source of truth for planned, in-flight and finished work:

**https://github.com/users/sensocc/projects/1**

**Before starting any task:**
1. Open the board.
2. If the task is not on the board, open an issue and add it to the board — with a work type and an
   effort tier — *before* starting.
3. Groom it into **Ready to be Taken** with a precise description and **Acceptance Criteria**
   checkboxes. Ungroomed cards stay in **To-Do**.
4. Move the card to **In Progress** when work begins.

**After finishing any task:**
1. For manually delivered work: set **Status** to **Done**, comment the version it shipped in (or
   the date, for non-versioned infrastructure), and close the issue. Pipeline work reaches **Done**
   through **Review** once its PR is merged and the issue closes.
2. Add anything the work revealed: a bug found in passing that you did not fix, a follow-up, a
   newly discovered gap. File it as a GitHub issue and put it on the board in **To-Do** with its work
   type and effort (groom it into Ready to be Taken when it has a description and acceptance
   criteria). A finding that lives only in a commit message is a finding that is lost.
3. Leave the board sorted by effort tier (`S` → `M` → `L` → `XL`), smaller higher.

**If scope changes mid-task:** update the board then, not at the end. A board that lags the work
is a board nobody trusts.

**Never** let a card describe behaviour that no longer exists. If a card quotes a number, re-measure
it when you touch that area — the cards are claims about the current build.

## 2. The board's own rules

- Five columns, in order: **To-Do** (inbox, not yet groomed) → **Ready to be Taken** (groomed:
  precise description + Acceptance Criteria; the pipeline queue) → **In Progress** (the pipeline
  holds the lock and is working) → **Review** (technically done, checked and reviewed; PR open and
  waiting only for human approval) → **Done**.
- **Work Type:** `QoL` · `Graphics` · `Gameplay` · `Quests & Activities` · `Online` ·
  `Miscellaneous`. GitHub reserves the bare field name `Type` for issue types, so the custom
  single-select field is called **Work Type**; its values are the six above.
- **Effort tiers:** `S` (under half a day) · `M` (a day or two) · `L` (most of a week) · `XL`
  (multi-session).
- Within a column, **smaller work sits higher**. The board view is sorted by **Effort**; do not
  rely on manual card order. If that sort is ever cleared, restore it as the first action.
- The issues list does **not** show the Project's custom fields or its effort ordering. The
  **board** is the canonical view; the issue list is a convenience.

## 3. The rest of the project's conventions

See `README.md` for the build, the test suite and how a version is cut. In short, and in force
for every change:

- **Measure before changing.** Say which quantity a change should move, then check it. Numbers in
  a commit message must have been read off the built thing, not recalled.
- **The test suite is load-bearing.** Never loosen an assertion to get green — update it to the
  new invariant, and say in a comment why the old one no longer holds.
- **Prove a fix by reverting it** and watching the new test fail, where practical.
- **Never leave scratch files.** Probes go in `$TMPDIR`, never in `tests/`.
- **Never rewrite published history.** Fixes land as the next patch, never a force-push.
- **Review comments live on the code.** Findings belong as inline review comments on the changed
  lines of the PR diff (GitHub Copilot Code Review posts these), not only as a link or note in a
  separate message or file. Findings that are out of scope become GitHub issues and board cards when
  they fit the backlog.
- **`Memory.md` is private** — excluded from git; never commit, push or paste it.

## 4. The task pipeline

- The queue is the board's **Ready to be Taken** column: cards there have a precise description and
  Acceptance Criteria. Cards in **To-Do** are not eligible until groomed. The pipeline labels must
  exist (`node tools/agent/board.mjs labels` bootstraps its own labels idempotently; the picker also
  honours `blocked`, `wontfix` and `duplicate` if someone creates them).
- The pipeline picks one at a time, in board effort order (`S` → `M` → `L` → `XL`). The default cap
  is `XL`; `--max-effort` can lower it. Labels `agent-running`, `needs-human`, `blocked`, `wontfix`
  and `duplicate` keep a card out of the queue.
- Record dependencies as GitHub issue relationships (`blocked by` / `blocking`) or with the `blocked`
  label, not only in the card body. The picker skips a card while any `blocked by` issue is open and
  reports which open card blocked it.
- One task at a time: a card in **In Progress** or **Review**, an open `agent-running` issue, or an
  open `agent/` PR blocks the next pick. When the PR opens, the card moves to **Review** with
  `needs-review`; `agent-running` is retained until the issue closes so `board.mjs reconcile` can
  move the card to **Done** after the human merges.
- The pipeline works in its own git worktree. It must not edit the main checkout, force-push, or
  rewrite history.
- It must never merge, approve, or close its own pull request. The human tests and approves.
- GitHub's official **Copilot Code Review** plugin posts findings as inline comments on the PR
  diff through our BYOK workflow. Valid out-of-scope findings are filed as issues labelled
  `from-review` and added to the board in **To-Do** with Work Type and Effort set; `board.mjs
  reconcile` also syncs any `from-review` issues that are not yet on the board.
- On failure the pipeline returns the card to **Ready to be Taken** with `needs-human` and leaves
  the worktree for inspection.
- Full details and recovery commands: `tools/agent/README.md`.
