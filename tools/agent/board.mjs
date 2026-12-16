#!/usr/bin/env node
/**
 * The task pipeline's only way to change GitHub state.
 *
 * Usage:
 *   node tools/agent/board.mjs labels
 *   node tools/agent/board.mjs start <issue>
 *   node tools/agent/board.mjs pr <issue> <pr-url>
 *   node tools/agent/board.mjs release <issue> "<reason>"
 *   node tools/agent/board.mjs done <issue> ["<note>"]
 *   node tools/agent/board.mjs follow-up "<title>" <work-type> <effort> <body-file>
 *   node tools/agent/board.mjs reconcile
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  WORK_TYPES,
  EFFORT_SET,
  STATUS,
  normalizeTitle,
  boardMeta,
  parseBoardMeta,
  readWorkType,
  readEffort,
} from './common.mjs';

const OWNER = 'sensocc';
const REPO = 'sensocc/Cyberparkour-Game';
const PROJECT = 1;
const RUNNING = 'agent-running';
const REVIEW = 'needs-review';
const HUMAN = 'needs-human';
const READY = 'agent-ready';
const AGENT = 'agent';
const FROM_REVIEW = 'from-review';

const STATUS_READY = STATUS.ready;
const STATUS_TODO = STATUS.todo;

const LABELS = [
  { name: READY, color: '0e8a16', description: 'Optional legacy label; grooming + Ready to be Taken is the queue' },
  { name: RUNNING, color: 'fbca04', description: 'The pipeline holds the lock for this task' },
  { name: REVIEW, color: '5319e7', description: 'A pipeline PR is waiting for human review' },
  { name: HUMAN, color: 'd73a4a', description: 'The pipeline released this; a human must decide' },
  { name: AGENT, color: '1d76db', description: 'Produced by the OpenCode task pipeline' },
  { name: FROM_REVIEW, color: '1d76db', description: 'Follow-up created from a pull-request review' },
];

const [command, rawNumber, ...rest] = process.argv.slice(2);

function gh(args, allowFailure = false) {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  } catch (error) {
    if (allowFailure) return '';
    const stderr = String(error.stderr ?? '').trim();
    throw new Error(`${error.message}${stderr ? ` :: ${stderr}` : ''}`);
  }
}

function issueUrl(number) {
  return `https://github.com/${REPO}/issues/${number}`;
}

function setStatus(number, value) {
  gh([
    'project', 'item-edit', String(PROJECT),
    '--owner', OWNER,
    '--url', issueUrl(number),
    '--field', 'Status',
    '--value', value,
  ]);
}

function setField(number, field, value) {
  gh([
    'project', 'item-edit', String(PROJECT),
    '--owner', OWNER,
    '--url', issueUrl(number),
    '--field', field,
    '--value', value,
  ]);
}

function editIssue(number, { add = [], remove = [], strict = false } = {}) {
  const args = ['issue', 'edit', String(number), '--repo', REPO];
  for (const label of add) args.push('--add-label', label);
  for (const label of remove) args.push('--remove-label', label);
  // base args (issue edit <n> --repo <repo>) already have length 5
  if (args.length <= 5) return;
  gh(args, !strict);
}

function comment(number, body) {
  gh(['issue', 'comment', String(number), '--repo', REPO, '--body', body]);
}

function numberOrDie() {
  const number = Number(rawNumber);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`expected an issue number, got "${rawNumber ?? ''}"`);
  }
  return number;
}

function labels() {
  for (const label of LABELS) {
    gh([
      'label', 'create', label.name,
      '--repo', REPO,
      '--color', label.color,
      '--description', label.description,
      '--force',
    ]);
    console.log(`label ${label.name}: ready`);
  }
}

function start() {
  const number = numberOrDie();
  // Label first: it is the cheap lock the picker checks before the board.
  editIssue(number, { add: [RUNNING], strict: true });
  try {
    setStatus(number, STATUS.inProgress);
  } catch (error) {
    editIssue(number, { remove: [RUNNING] });
    throw error;
  }
  comment(number, `Task pipeline started at ${new Date().toISOString()}.`);
  console.log(`#${number}: In Progress, ${RUNNING} added`);
}

function pr() {
  const number = numberOrDie();
  const url = rest[0];
  if (!url) throw new Error('expected a pull request URL');
  // The task is technically done, checked and reviewed; only human approval remains.
  editIssue(number, { add: [REVIEW], strict: true });
  try {
    setStatus(number, STATUS.review);
  } catch (error) {
    // Do not leave the card labelled as in review, and do not leave it wedged in
    // In Progress: return it to Ready to be Taken with needs-human and record the PR.
    // Each step is tracked so the message describes the state actually reached.
    editIssue(number, { remove: [REVIEW] });
    let blocked = false;
    let unlocked = false;
    let moved = false;
    try { editIssue(number, { add: [HUMAN], strict: true }); blocked = true; } catch { /* best effort */ }
    if (blocked) {
      try { editIssue(number, { remove: [RUNNING], strict: true }); unlocked = true; } catch { /* best effort */ }
    }
    if (unlocked) {
      try { setStatus(number, STATUS_READY); moved = true; } catch { /* best effort */ }
    }
    const where = moved
      ? `returned to ${STATUS_READY} with ${HUMAN}`
      : `partial recovery (${HUMAN}=${blocked}, ${RUNNING} removed=${unlocked}); run board.mjs release ${number}`;
    try {
      comment(number, `Review PR: ${url} (status update to ${STATUS.review} failed; ${where})`);
    } catch {
      // Keep the original error; the state above is still the best record.
    }
    throw error;
  }
  // The lock stays until the issue is closed, so reconcile can find it after merge.
  comment(number, `Review PR: ${url}`);
  console.log(`#${number}: ${STATUS.review}, ${REVIEW} added; ${RUNNING} retained until merge`);
}

function release() {
  const number = numberOrDie();
  const reason = rest.join(' ').trim() || 'The pipeline stopped without a reason.';
  // Add the block and drop the lock before moving the card, so a failure cannot
  // leave a relaxed card that is still permanently locked. Removing a label that
  // is already absent is acceptable (for example after a partial pr() recovery).
  editIssue(number, { add: [HUMAN], strict: true });
  editIssue(number, { remove: [RUNNING], strict: true });
  editIssue(number, { remove: [REVIEW] });
  setStatus(number, STATUS_READY);
  comment(number, `Task pipeline released this back to ${STATUS_READY}:\n\n${reason}`);
  console.log(`#${number}: ${STATUS_READY}, ${HUMAN} added`);
}

function done() {
  const number = numberOrDie();
  const note = rest.join(' ').trim() || 'Shipped.';
  setStatus(number, STATUS.done);
  editIssue(number, { remove: [RUNNING, REVIEW] });
  comment(number, note);
  console.log(`#${number}: Done`);
}

function followUpBodyWithMeta(body, type, effort) {
  return `${body.trim()}\n\n${boardMeta(type, effort)}\n`;
}

function createFollowUp({ title, type, effort, body }) {
  if (!title || title.trim().length < 10) throw new Error('follow-up title is too short');
  if (!WORK_TYPES.includes(type)) throw new Error(`unknown work type "${type}"`);
  if (!EFFORT_SET.has(effort)) throw new Error(`unknown effort "${effort}"`);

  const existing = JSON.parse(gh([
    'issue', 'list', '--repo', REPO, '--state', 'all', '--limit', '1000',
    '--json', 'number,title,url',
  ]));
  const wanted = normalizeTitle(title);
  const found = existing.find((issue) => normalizeTitle(issue.title) === wanted);
  if (found) {
    console.log(`follow-up exists: #${found.number} ${found.url}`);
    return found;
  }

  gh(['label', 'create', FROM_REVIEW, '--repo', REPO, '--color', '1d76db',
    '--description', LABELS.find((label) => label.name === FROM_REVIEW).description, '--force'], true);
  const finalBody = followUpBodyWithMeta(body, type, effort);
  const url = gh([
    'issue', 'create', '--repo', REPO,
    '--title', title.trim(),
    '--body', finalBody,
    '--label', FROM_REVIEW,
  ]);
  const match = url.match(/\/issues\/(\d+)$/);
  if (!match) throw new Error(`unexpected issue URL: ${url}`);
  const number = Number(match[1]);

  try {
    gh(['project', 'item-add', String(PROJECT), '--owner', OWNER, '--url', url, '--format', 'json']);
    setField(number, 'Work Type', type);
    setField(number, 'Effort', effort);
    setStatus(number, STATUS_TODO);
    console.log(`follow-up created: #${number} ${url} (on board in ${STATUS_TODO})`);
  } catch (error) {
    console.log(`follow-up created: #${number} ${url} (board add failed; reconcile will sync)`);
    console.log(String(error.message).split('\n')[0]);
  }
  return { number, url };
}

function followUp() {
  const [title, type, effort, bodyFile] = [rawNumber, ...rest];
  if (!title || !type || !effort || !bodyFile) {
    throw new Error('usage: board.mjs follow-up <title> <work-type> <effort> <body-file>');
  }
  const body = readFileSync(bodyFile, 'utf8');
  if (!/##\s*Description/i.test(body) || !/##\s*Acceptance criteria/i.test(body) || !/- \[ \]/.test(body)) {
    throw new Error('follow-up body must have a Description and Acceptance criteria with checkboxes');
  }
  createFollowUp({ title, type, effort, body });
}

function reconcile() {
  // 1. Closed issues still carrying the lock/review labels move to Done.
  const closed = new Map();
  for (const label of [RUNNING, REVIEW]) {
    let issues;
    try {
      issues = JSON.parse(gh([
        'issue', 'list', '--repo', REPO, '--state', 'all',
        '--label', label, '--limit', '50', '--json', 'number,state,title',
      ]));
    } catch (error) {
      if (/not found|no labels|could not find/i.test(String(error.message))) continue;
      throw error;
    }
    for (const issue of issues) {
      if (issue.state === 'CLOSED') closed.set(issue.number, issue);
      else console.log(`reconcile: #${issue.number} still open`);
    }
  }

  for (const issue of closed.values()) {
    setStatus(issue.number, STATUS.done);
    editIssue(issue.number, { remove: [RUNNING, REVIEW] });
    comment(issue.number, `Merged/closed; the pipeline moved this to Done at ${new Date().toISOString()}.`);
    console.log(`reconcile: #${issue.number} -> Done`);
  }
  if (closed.size === 0) console.log('reconcile: no closed cards to move to Done');

  // 2. Auto-filed review follow-ups that the workflow could not put on the board.
  let followUps;
  try {
    followUps = JSON.parse(gh([
      'issue', 'list', '--repo', REPO, '--state', 'open',
      '--label', FROM_REVIEW, '--limit', '100',
      '--json', 'number,title,body,url',
    ]));
  } catch (error) {
    if (/not found|no labels|could not find/i.test(String(error.message))) {
      console.log('reconcile: no from-review label yet');
      return;
    }
    throw error;
  }
  if (followUps.length === 0) {
    console.log('reconcile: no open from-review issues');
    return;
  }

  let items;
  try {
    items = JSON.parse(gh([
      'project', 'item-list', String(PROJECT),
      '--owner', OWNER, '--format', 'json', '--limit', '1000',
    ])).items;
  } catch {
    console.log('reconcile: could not list board items; leaving follow-ups for next run');
    return;
  }
  if (items.length >= 1000) {
    console.log('::warning::reconcile: board listing hit the 1000-item cap; skipping from-review sync');
    return;
  }
  const itemByNumber = new Map();
  for (const item of items) {
    const number = Number(item.content?.number);
    if (Number.isFinite(number)) itemByNumber.set(number, item);
  }

  let synced = 0;
  for (const issue of followUps) {
    const existing = itemByNumber.get(issue.number);
    if (existing?.status) continue;
    const meta = parseBoardMeta(issue.body) ?? { type: 'Miscellaneous', effort: 'M' };
    try {
      if (!existing) {
        gh(['project', 'item-add', String(PROJECT), '--owner', OWNER, '--url', issue.url, '--format', 'json']);
      }
      // Only fill fields that are currently empty, so a human's edit on a
      // no-status card is never overwritten.
      const existingType = readWorkType(existing);
      const existingEffort = readEffort(existing);
      if (!existingType) setField(issue.number, 'Work Type', meta.type);
      if (!existingEffort) setField(issue.number, 'Effort', meta.effort);
      // Status last: if a field write fails the card has no Status, so the next
      // reconcile retries it instead of skipping an invisible card.
      setStatus(issue.number, STATUS_TODO);
      console.log(`reconcile: from-review #${issue.number} -> board ${STATUS_TODO} [${meta.type}/${meta.effort}]`);
      synced += 1;
    } catch (error) {
      console.log(`reconcile: could not add #${issue.number}: ${String(error.message).split('\n')[0]}`);
    }
  }
  console.log(`reconcile: synced ${synced} follow-up issue(s)`);
}

try {
  switch (command) {
    case 'labels': labels(); break;
    case 'start': start(); break;
    case 'pr': pr(); break;
    case 'release': release(); break;
    case 'done': done(); break;
    case 'follow-up': followUp(); break;
    case 'reconcile': reconcile(); break;
    default:
      throw new Error(`unknown command "${command ?? ''}"`);
  }
} catch (error) {
  console.error(String(error?.message ?? error).split('\n')[0]);
  process.exit(1);
}
