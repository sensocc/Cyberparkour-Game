/**
 * The task pipeline's state machine and picker, exercised through the real
 * scripts with a fake `gh` first on PATH.
 *
 * These tests exist because the first version of this pipeline removed the very
 * `agent-running` label that `reconcile` searched for, so one successful task
 * left the board wedged on In Progress forever. The last two tests pin that.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

let temp = '';
let scenarioPath = '';
let logPath = '';

const ISSUE = {
  number: 777,
  title: 'Test task alpha',
  url: 'https://github.com/sensocc/Cyberparkour-Game/issues/777',
  labels: [{ name: 'agent-ready' }],
};

const ITEM = {
  content: {
    type: 'Issue',
    number: 777,
    title: 'Test task alpha',
    url: ISSUE.url,
    body: 'A test task.',
  },
  status: 'To-Do',
  effort: 'S',
  'work Type': 'QoL',
};

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8'));
const args = process.argv.slice(2);
const value = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};
const reply = (payload) => {
  process.stdout.write(JSON.stringify(payload));
  process.exit(0);
};
const log = (line) => fs.appendFileSync(process.env.FAKE_GH_LOG, line + '\\n');

if (args[0] === 'issue' && args[1] === 'list') {
  const label = value('--label');
  const state = value('--state');
  if (label === 'agent-running' && state === 'all') reply(scenario.runningAll ?? []);
  if (label === 'needs-review' && state === 'all') reply(scenario.reviewAll ?? []);
  if (label === 'agent-running') reply(scenario.running ?? []);
  if (label === 'agent-ready') reply(scenario.ready ?? []);
  reply([]);
}
if (args[0] === 'pr' && args[1] === 'list') reply(scenario.prs ?? []);
if (args[0] === 'project' && args[1] === 'item-list') reply({ items: scenario.items ?? [] });
if (args[0] === 'issue' && args[1] === 'view') reply(scenario.issue ?? {});
log(args.join(' '));
process.exit(0);
`;

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'cyberparkour-agent-'));
  scenarioPath = join(temp, 'scenario.json');
  logPath = join(temp, 'gh.log');
  const fake = join(temp, 'gh');
  writeFileSync(fake, FAKE_GH);
  chmodSync(fake, 0o755);
});

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function run(script: 'pick-task.mjs' | 'board.mjs', args: string[], scenario: unknown): string {
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, '');
  execFileSync(process.execPath, [join(repoRoot, 'tools/agent', script), ...args], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PATH: `${temp}:${process.env.PATH ?? ''}`,
      FAKE_GH_SCENARIO: scenarioPath,
      FAKE_GH_LOG: logPath,
    },
    encoding: 'utf8',
  });
  return readFileSync(logPath, 'utf8');
}

function pick(scenario: unknown, args: string[] = []): { action: string; reason?: string; branch?: string; worktree?: string } {
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, '');
  const stdout = execFileSync(process.execPath, [join(repoRoot, 'tools/agent/pick-task.mjs'), ...args], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PATH: `${temp}:${process.env.PATH ?? ''}`,
      FAKE_GH_SCENARIO: scenarioPath,
      FAKE_GH_LOG: logPath,
    },
    encoding: 'utf8',
  });
  return JSON.parse(stdout);
}

describe('the task picker', () => {
  it('is idle when no issue is armed', () => {
    const result = pick({ ready: [], running: [], prs: [], items: [] });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('agent-ready');
  });

  it('takes one armed To-Do card and names the branch and worktree', () => {
    const result = pick({ ready: [ISSUE], running: [], prs: [], items: [ITEM] });
    expect(result.action).toBe('take');
    expect(result.branch).toBe('agent/777-test-task-alpha');
    expect(result.worktree).toBe('agent-777-test-task-alpha');
  });

  it('reaches XL tasks by default', () => {
    const result = pick({
      ready: [ISSUE],
      running: [],
      prs: [],
      items: [{ ...ITEM, effort: 'XL' }],
    });
    expect(result.action).toBe('take');
  });

  it('waits while an agent PR is open', () => {
    const result = pick({
      ready: [ISSUE],
      running: [],
      prs: [{
        number: 99,
        title: 'Agent PR',
        url: 'https://github.com/sensocc/Cyberparkour-Game/pull/99',
        headRefName: 'agent/777-test-task-alpha',
      }],
      items: [ITEM],
    });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('open agent PR');
  });

  it('waits while any board card is In Progress', () => {
    const result = pick({
      ready: [ISSUE],
      running: [],
      prs: [],
      items: [{ ...ITEM, status: 'In Progress' }],
    });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('In Progress');
  });
});

describe('the board state machine', () => {
  it('bootstraps every label the pipeline uses', () => {
    const log = run('board.mjs', ['labels'], {});
    for (const label of ['agent-ready', 'agent-running', 'needs-review', 'needs-human', 'agent']) {
      expect(log).toContain(`label create ${label}`);
    }
  });

  it('keeps the agent-running lock when a PR opens', () => {
    const log = run('board.mjs', ['pr', '777', 'https://github.com/sensocc/Cyberparkour-Game/pull/99'], {});
    expect(log).toContain('--add-label needs-review');
    expect(log).not.toContain('--remove-label agent-running');
  });

  it('moves a merged task to Done by reconciling the closed lock issue', () => {
    const log = run('board.mjs', ['reconcile'], {
      runningAll: [{ number: 777, state: 'CLOSED', title: 'Test task alpha' }],
      reviewAll: [],
    });
    expect(log).toContain('--field Status --value Done');
    expect(log).toContain('--remove-label agent-running');
    expect(log).toContain('--remove-label needs-review');
  });

  it('blocks the card with needs-human and drops the lock before releasing to To-Do', () => {
    const log = run('board.mjs', ['release', '777', 'needs a human'], {});
    const lines = log.trim().split('\n');
    const block = lines.findIndex((line) => line.includes('--add-label needs-human'));
    const unlock = lines.findIndex((line) => line.includes('--remove-label agent-running'));
    const toTodo = lines.findIndex((line) => line.includes('--field Status --value To-Do'));
    expect(block).toBeGreaterThanOrEqual(0);
    expect(unlock).toBeGreaterThan(block);
    expect(toTodo).toBeGreaterThan(unlock);
  });
});
