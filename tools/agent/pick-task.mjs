#!/usr/bin/env node
/**
 * Picks at most one task from the board's Ready to be Taken column.
 *
 * Read-only: it never changes an issue, a card or a label. The orchestrator
 * (`tools/agent/board.mjs start`) takes the lock once this returns `take`.
 *
 * Usage:
 *   node tools/agent/pick-task.mjs [--max-effort S|M|L|XL]
 *
 * Output is JSON on stdout:
 *   { action: "take", issue, branch, worktree }
 *   { action: "wait", reason }
 *   { action: "error", reason }
 */
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { STATUS } from './common.mjs';

const OWNER = 'sensocc';
const REPO = 'sensocc/Cyberparkour-Game';
const PROJECT = 1;
const READY_STATUS = STATUS.ready;
const BUSY_STATUSES = new Set([STATUS.inProgress, STATUS.review]);
const RUNNING = 'agent-running';
const BLOCKED = new Set(['agent-running', 'needs-human', 'blocked', 'wontfix', 'duplicate']);
const EFFORT_RANK = { S: 0, M: 1, L: 2, XL: 3 };

const argv = process.argv.slice(2);
const maxIndex = argv.indexOf('--max-effort');
const maxEffort = maxIndex >= 0 ? String(argv[maxIndex + 1]).toUpperCase() : 'XL';
if (!(maxEffort in EFFORT_RANK)) {
  console.log(JSON.stringify({ action: 'error', reason: `unknown --max-effort ${maxEffort}` }));
  process.exit(1);
}
const maxRank = EFFORT_RANK[maxEffort];

function gh(args) {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch (error) {
    const stderr = String(error.stderr ?? '').trim();
    throw new Error(`${error.message}${stderr ? ` :: ${stderr}` : ''}`);
  }
}

function ghJson(args) {
  return JSON.parse(gh(args));
}

function issueList(args) {
  try {
    return ghJson(['issue', 'list', '--repo', REPO, ...args]);
  } catch (error) {
    // A missing label is an empty set, not a pipeline failure.
    if (/not found|no labels|could not find/i.test(String(error.message))) return [];
    throw error;
  }
}

function wait(reason) {
  console.log(JSON.stringify({ action: 'wait', reason }, null, 2));
  process.exit(0);
}

function error(reason) {
  console.log(JSON.stringify({ action: 'error', reason }, null, 2));
  process.exit(1);
}

function slugify(title) {
  const slug = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug || 'task';
}

function existingNames() {
  const worktrees = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => basename(line.slice('worktree '.length).trim()));
  const branches = execFileSync('git', ['branch', '--list', '--format=%(refname:short)'], {
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return { worktrees: new Set(worktrees), branches: new Set(branches) };
}

try {
  // Cheap locks first: no project query unless a task can actually be picked.
  // (After the Ready to be Taken queue, the project listing is the only way to
  // know what is ready, so idle runs do make one project query.)
  const running = issueList(['--state', 'open', '--label', RUNNING, '--limit', '20', '--json', 'number,title,url']);
  if (running.length > 0) {
    wait(`already running #${running[0].number}: ${running[0].title}`);
  }

  const openPrs = ghJson([
    'pr', 'list', '--repo', REPO, '--state', 'open', '--limit', '100',
    '--json', 'number,title,url,headRefName',
  ]);
  const agentPr = openPrs.find((pr) => String(pr.headRefName).startsWith('agent/'));
  if (agentPr) {
    wait(`open agent PR #${agentPr.number}: ${agentPr.title} (${agentPr.url})`);
  }

  const items = ghJson([
    'project', 'item-list', String(PROJECT),
    '--owner', OWNER,
    '--format', 'json',
    '--limit', '1000',
  ]).items;
  if (items.length >= 1000) {
    wait('board listing hit the 1000-item cap; refusing to pick from a truncated board');
  }

  const busy = items.filter((item) => BUSY_STATUSES.has(item.status));
  if (busy.length > 0) {
    const first = busy[0];
    wait(`board already has one ${first.status} card: #${first.content?.number ?? '?'} ${first.content?.title ?? first.title ?? ''}`);
  }

  // The picker needs issue labels for the block-list, so one cheap list of open issues.
  const openIssues = issueList([
    '--state', 'open', '--limit', '1000',
    '--json', 'number,title,url,labels',
  ]);
  if (openIssues.length >= 1000) {
    wait('open-issue listing hit the 1000-item cap; refusing to pick from a truncated list');
  }
  const openByNumber = new Map(openIssues.map((issue) => [issue.number, issue]));

  const candidates = items
    .filter((item) => item.status === READY_STATUS)
    .filter((item) => item.content?.type === 'Issue')
    .map((item) => {
      const number = Number(item.content?.number);
      const issue = openByNumber.get(number);
      if (!issue) return null;
      const labels = new Set((issue.labels ?? []).map((label) => label.name));
      if ([...labels].some((label) => BLOCKED.has(label))) return null;
      const effort = String(item.effort ?? 'XL').toUpperCase();
      if (!(effort in EFFORT_RANK) || EFFORT_RANK[effort] > maxRank) return null;
      return {
        number,
        title: issue.title,
        url: issue.url,
        body: String(item.content?.body ?? '').slice(0, 4000),
        type: item['work Type'] ?? item['Work Type'] ?? 'Miscellaneous',
        effort,
        labels: [...labels],
      };
    })
    .filter(Boolean)
    .sort((a, b) => EFFORT_RANK[a.effort] - EFFORT_RANK[b.effort] || a.number - b.number);

  if (candidates.length === 0) {
    wait(`no ${READY_STATUS} card on the board at or below effort ${maxEffort}`);
  }

  const chosen = candidates[0];
  const { worktrees, branches } = existingNames();
  const baseBranch = `agent/${chosen.number}-${slugify(chosen.title)}`;
  const baseWorktree = baseBranch.replaceAll('/', '-');
  let branch = baseBranch;
  let worktree = baseWorktree;
  for (let suffix = 2; suffix < 20; suffix += 1) {
    if (!branches.has(branch) && !worktrees.has(worktree)) break;
    branch = `${baseBranch}-${suffix}`;
    worktree = `${baseWorktree}-${suffix}`;
  }

  console.log(JSON.stringify({
    action: 'take',
    reason: null,
    issue: chosen,
    branch,
    worktree,
  }, null, 2));
} catch (caught) {
  error(String(caught?.message ?? caught).split('\n')[0]);
}
