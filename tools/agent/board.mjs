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
 *   node tools/agent/board.mjs reconcile
 */
import { execFileSync } from 'node:child_process';

const OWNER = 'sensocc';
const REPO = 'sensocc/Cyberparkour-Game';
const PROJECT = 1;
const RUNNING = 'agent-running';
const REVIEW = 'needs-review';
const HUMAN = 'needs-human';
const READY = 'agent-ready';
const AGENT = 'agent';

const LABELS = [
  { name: READY, color: '0e8a16', description: 'Ready for the OpenCode task pipeline' },
  { name: RUNNING, color: 'fbca04', description: 'The pipeline holds the lock for this task' },
  { name: REVIEW, color: '5319e7', description: 'A pipeline PR is waiting for human review' },
  { name: HUMAN, color: 'd73a4a', description: 'The pipeline released this; a human must decide' },
  { name: AGENT, color: '1d76db', description: 'Produced by the OpenCode task pipeline' },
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
    setStatus(number, 'In Progress');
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
  // The lock stays until the issue is closed, so reconcile can find it after merge.
  editIssue(number, { add: [REVIEW], strict: true });
  comment(number, `Review PR: ${url}`);
  console.log(`#${number}: ${REVIEW} added; ${RUNNING} retained until merge`);
}

function release() {
  const number = numberOrDie();
  const reason = rest.join(' ').trim() || 'The pipeline stopped without a reason.';
  // Add the block and drop the lock before moving the card, so a failure cannot
  // leave a To-Do card that is still permanently locked.
  editIssue(number, { add: [HUMAN], strict: true });
  editIssue(number, { remove: [RUNNING], strict: true });
  setStatus(number, 'To-Do');
  comment(number, `Task pipeline released this back to To-Do:\n\n${reason}`);
  console.log(`#${number}: To-Do, ${HUMAN} added`);
}

function done() {
  const number = numberOrDie();
  const note = rest.join(' ').trim() || 'Shipped.';
  setStatus(number, 'Done');
  editIssue(number, { remove: [RUNNING, REVIEW] });
  comment(number, note);
  console.log(`#${number}: Done`);
}

function reconcile() {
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

  if (closed.size === 0) {
    console.log('reconcile: nothing to move to Done');
    return;
  }

  for (const issue of closed.values()) {
    setStatus(issue.number, 'Done');
    editIssue(issue.number, { remove: [RUNNING, REVIEW] });
    comment(issue.number, `Merged/closed; the pipeline moved this to Done at ${new Date().toISOString()}.`);
    console.log(`reconcile: #${issue.number} -> Done`);
  }
}

try {
  switch (command) {
    case 'labels': labels(); break;
    case 'start': start(); break;
    case 'pr': pr(); break;
    case 'release': release(); break;
    case 'done': done(); break;
    case 'reconcile': reconcile(); break;
    default:
      throw new Error(`unknown command "${command ?? ''}"`);
  }
} catch (error) {
  console.error(String(error?.message ?? error).split('\n')[0]);
  process.exit(1);
}
