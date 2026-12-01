# Standing instructions — Cyberparkour

Rules that apply to **every** task in this repository, not just the one in flight.

## 1. Keep `KANBAN.md` current — this is not optional

`KANBAN.md` is the single source of truth for planned, in-flight and finished work.

**Before starting any task:**
1. Read `KANBAN.md`.
2. Move the item you are about to work on from **To-Do** to **In Progress**.
3. If the task is not on the board, add it — with a type and an effort tier — *before* starting.

**After finishing any task:**
1. Move the item to **Done**, and add the version it shipped in.
2. Add anything the work revealed: a bug found in passing that you did not fix, a follow-up, a
   newly discovered gap. A finding that lives only in a commit message is a finding that is lost.
3. Re-sort each column by effort tier (`S` → `M` → `L` → `XL`), smaller higher.

**If scope changes mid-task:** update the board then, not at the end. A board that lags the work
is a board nobody trusts.

**Never** let a board entry describe behaviour that no longer exists. If an item's note quotes a
number, re-measure it when you touch that area — the notes are claims about the current build.

## 2. The board's own rules

- Three columns only: **To-Do**, **In Progress**, **Done**.
- Types: `QoL` · `Graphics` · `Gameplay` · `Quests & Activities` · `Online` · `Miscellaneous`.
- Effort tiers: `S` (under half a day) · `M` (a day or two) · `L` (most of a week) · `XL`
  (multi-session).
- Within a column, **smaller work sits higher**.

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
- **`Memory.md` is private** — excluded from git; never commit, push or paste it.
