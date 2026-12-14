#!/usr/bin/env node
/**
 * The task pipeline's only way to change GitHub state.
 *
 * Usage:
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

function editIssue(number, { add = [], remove = [] } = {}) {
  const args = ['issue', 'edit', String(number), '--repo', REPO];
  for (const label of add) args.push('--add-label', label);
  for (const label of remove) args.push('--remove-label', label);
  if (args.length > 4) gh(args, true);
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

function start() {
  const number = numberOrDie();
  // Label first: it is the cheap lock the picker checks before the board.
  // This one is strict: without it, a later run could start a second task.
  gh(['issue', 'edit', String(number), '--repo', REPO, '--add-label', RUNNING]);
  try {
    setStatus(number, 'In Progress');
  } catch (error) {
    gh(['issue', 'edit', String(number), '--repo', REPO, '--remove-label', RUNNING], true);
    throw error;
  }
  comment(number, `Task pipeline started at ${new Date().toISOString()}.`);
  console.log(`#${number}: In Progress, ${RUNNING} added`);
}

function pr() {
  const number = numberOrDie();
  const url = rest[0];
  if (!url) throw new Error('expected a pull request URL');
  editIssue(number, { remove: [RUNNING], add: [REVIEW] });
  comment(number, `Review PR: ${url}`);
  console.log(`#${number}: ${RUNNING} removed, ${REVIEW} added, PR linked`);
}

function release() {
  const number = numberOrDie();
  const reason = rest.join(' ').trim() || 'The pipeline stopped without a reason.';
  setStatus(number, 'To-Do');
  editIssue(number, { remove: [RUNNING], add: [HUMAN] });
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
  let running;
  try {
    running = JSON.parse(gh([
      'issue', 'list', '--repo', REPO, '--state', 'all',
      '--label', RUNNING, '--limit', '50', '--json', 'number,state,title',
    ]));
  } catch (error) {
    if (/not found|no labels|could not find/i.test(String(error.message))) {
      console.log('reconcile: no agent-running label yet');
      return;
    }
    throw error;
  }

  if (running.length === 0) {
    console.log('reconcile: nothing in flight');
    return;
  }

  let moved = 0;
  for (const issue of running) {
    if (issue.state !== 'CLOSED') {
      console.log(`reconcile: #${issue.number} still open`);
      continue;
    }
    setStatus(issue.number, 'Done');
    editIssue(issue.number, { remove: [RUNNING, REVIEW] });
    comment(issue.number, `Merged/closed; the pipeline moved this to Done at ${new Date().toISOString()}.`);
    moved += 1;
  }
  console.log(`reconcile: moved ${moved} closed task(s) to Done`);
}

try {
  switch (command) {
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
