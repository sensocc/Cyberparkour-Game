/**
 * The task pipeline's state machine and picker, exercised through the real
 * scripts with a fake `gh` first on PATH.
 *
 * The first version of this pipeline removed the very `agent-running` label that
 * `reconcile` searched for, so one successful task left the board wedged on In
 * Progress forever. The last tests pin that and the five-column flow:
 * To-Do -> Ready to be Taken -> In Progress -> Review -> Done.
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

const READY_STATUS = 'Ready to be Taken';
const ISSUE = {
  number: 777,
  title: 'Test task alpha',
  url: 'https://github.com/sensocc/Cyberparkour-Game/issues/777',
  labels: [],
};

const ITEM = {
  content: {
    type: 'Issue',
    number: 777,
    title: 'Test task alpha',
    url: ISSUE.url,
    body: 'A test task.',
  },
  status: READY_STATUS,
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
const log = (line) => fs.appendFileSync(process.env.FAKE_GH_LOG, line + '\\n');
const reply = (payload) => {
  log(args.join(' '));
  fs.writeSync(1, JSON.stringify(payload));
  process.exit(0);
};

if (args[0] === 'issue' && args[1] === 'list') {
  const label = value('--label');
  const state = value('--state');
  if (label === 'agent-running' && state === 'all') reply(scenario.runningAll ?? []);
  if (label === 'needs-review' && state === 'all') reply(scenario.reviewAll ?? []);
  if (label === 'from-review') reply(scenario.fromReview ?? []);
  if (label === 'agent-running') reply(scenario.running ?? []);
  if (label && label !== 'from-review') reply([]);
  if (state === 'all') reply(scenario.allIssues ?? []);
  reply(scenario.openIssues ?? []);
}
if (args[0] === 'pr' && args[1] === 'list') reply(scenario.prs ?? []);
if (args[0] === 'project' && args[1] === 'item-list') reply({ items: scenario.items ?? [] });
if (args[0] === 'project' && args[1] === 'item-add') reply({ id: 'PVTI_new' });
if (args[0] === 'issue' && args[1] === 'view') {
  const number = Number(args[2]);
  const blockers = scenario.blockedBy?.[number];
  if (blockers) reply({ blockedBy: { nodes: blockers } });
  reply(scenario.issue ?? { blockedBy: { nodes: [] } });
}
const failPatterns = Array.isArray(scenario.failOn) ? scenario.failOn : [scenario.failOn].filter(Boolean);
if (failPatterns.some((pattern) => args.join(' ').includes(pattern))) {
  process.stderr.write('simulated failure');
  process.exit(1);
}
log(args.join(' '));
if (args[0] === 'issue' && args[1] === 'create') {
  fs.writeSync(1, scenario.createdIssueUrl ?? 'https://github.com/sensocc/Cyberparkour-Game/issues/888');
}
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

function pick(scenario: unknown, args: string[] = []): {
  action: string;
  reason?: string;
  branch?: string;
  worktree?: string;
  issue?: { number: number };
  skipped?: { number: number; title: string; blockedBy: number[]; reason: string }[];
} {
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
  it('is idle when no card is Ready to be Taken', () => {
    const result = pick({ openIssues: [ISSUE], running: [], prs: [], items: [{ ...ITEM, status: 'To-Do' }] });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain(READY_STATUS);
  });

  it('takes one Ready to be Taken card and names the branch and worktree', () => {
    const result = pick({ openIssues: [ISSUE], running: [], prs: [], items: [ITEM] });
    expect(result.action).toBe('take');
    expect(result.branch).toBe('agent/777-test-task-alpha');
    expect(result.worktree).toBe('agent-777-test-task-alpha');
  });

  it('prefers the smaller effort tier', () => {
    const larger = {
      ...ITEM,
      content: { ...ITEM.content, number: 776, title: 'Larger task', url: 'https://github.com/sensocc/Cyberparkour-Game/issues/776' },
      effort: 'M',
    };
    const result = pick({
      openIssues: [ISSUE, { ...ISSUE, number: 776, title: 'Larger task' }],
      running: [],
      prs: [],
      items: [larger, ITEM],
    });
    expect(result.action).toBe('take');
    expect(result.issue?.number).toBe(777);
  });

  it('reaches XL tasks by default', () => {
    const result = pick({
      openIssues: [ISSUE],
      running: [],
      prs: [],
      items: [{ ...ITEM, effort: 'XL' }],
    });
    expect(result.action).toBe('take');
  });

  it('waits while an agent PR is open', () => {
    const result = pick({
      openIssues: [ISSUE],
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
      openIssues: [ISSUE],
      running: [],
      prs: [],
      items: [{ ...ITEM, status: 'In Progress' }],
    });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('In Progress');
  });

  it('waits while any board card is in Review', () => {
    const result = pick({
      openIssues: [ISSUE],
      running: [],
      prs: [],
      items: [{ ...ITEM, status: 'Review' }],
    });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('Review');
  });

  it('waits when the board listing hits its cap', () => {
    const items = Array.from({ length: 1000 }, (_, index) => ({
      ...ITEM,
      content: { ...ITEM.content, number: 1000 + index },
    }));
    const result = pick({ openIssues: [ISSUE], running: [], prs: [], items });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('1000-item cap');
  });

  it('waits when the open-issue listing hits its cap', () => {
    const openIssues = Array.from({ length: 1000 }, (_, index) => ({ ...ISSUE, number: 1000 + index }));
    const result = pick({ openIssues, running: [], prs: [], items: [ITEM] });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('1000-item cap');
  });

  it('skips a card blocked by an open issue and picks the next eligible one', () => {
    const blocked = {
      number: 776,
      title: 'Blocked task',
      url: 'https://github.com/sensocc/Cyberparkour-Game/issues/776',
      labels: [],
    };
    const blockedItem = {
      ...ITEM,
      content: { ...ITEM.content, number: 776, title: 'Blocked task', url: blocked.url },
    };
    const result = pick({
      openIssues: [blocked, ISSUE],
      blockedBy: {
        776: [{ number: 5, state: 'OPEN', title: 'Dependency task' }],
      },
      running: [],
      prs: [],
      items: [blockedItem, ITEM],
    });
    expect(result.action).toBe('take');
    expect(result.issue?.number).toBe(777);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped?.[0]).toMatchObject({ number: 776, blockedBy: [5] });
    expect(result.skipped?.[0]?.reason).toContain('blocked by open #5');
  });

  it('picks a card whose blockers are closed', () => {
    const result = pick({
      openIssues: [ISSUE],
      blockedBy: {
        777: [{ number: 5, state: 'CLOSED', title: 'Finished dependency' }],
      },
      running: [],
      prs: [],
      items: [ITEM],
    });
    expect(result.action).toBe('take');
    expect(result.issue?.number).toBe(777);
    expect(result.skipped).toEqual([]);
  });

  it('waits and names the blockers when every candidate is gated', () => {
    const result = pick({
      openIssues: [ISSUE],
      blockedBy: {
        777: [
          { number: 3, state: 'OPEN', title: 'Tests' },
          { number: 4, state: 'OPEN', title: 'Database' },
        ],
      },
      running: [],
      prs: [],
      items: [ITEM],
    });
    expect(result.action).toBe('wait');
    expect(result.reason).toContain('#777');
    expect(result.reason).toContain('blocked by open #3');
    expect(result.reason).toContain('#4');
  });

  it('skips a card blocked by needs-human even when it sorts first, and takes the next eligible one', () => {
    const blocked = {
      number: 776,
      title: 'Blocked task',
      url: 'https://github.com/sensocc/Cyberparkour-Game/issues/776',
      labels: [{ name: 'needs-human' }],
    };
    const blockedItem = {
      ...ITEM,
      content: { ...ITEM.content, number: 776, title: 'Blocked task', url: blocked.url },
    };
    const result = pick({
      openIssues: [blocked, ISSUE],
      running: [],
      prs: [],
      items: [blockedItem, ITEM],
    });
    expect(result.action).toBe('take');
    expect(result.issue?.number).toBe(777);
  });
});

describe('the board state machine', () => {
  it('bootstraps every label the pipeline uses, including from-review', () => {
    const log = run('board.mjs', ['labels'], {});
    for (const label of ['agent-ready', 'agent-running', 'needs-review', 'needs-human', 'agent', 'from-review']) {
      expect(log).toContain(`label create ${label}`);
    }
  });

  it('moves a PR card to Review and keeps the agent-running lock', () => {
    const log = run('board.mjs', ['pr', '777', 'https://github.com/sensocc/Cyberparkour-Game/pull/99'], {});
    expect(log).toContain('--add-label needs-review');
    expect(log).toContain('--field Status --value Review');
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

  it('returns the card to Ready to be Taken with needs-human when the Review status fails', () => {
    expect(() => run('board.mjs', ['pr', '777', 'https://github.com/sensocc/Cyberparkour-Game/pull/99'], {
      failOn: '--field Status --value Review',
    })).toThrow();
    const log = readFileSync(logPath, 'utf8');
    expect(log).toContain('--add-label needs-review');
    expect(log).toContain('--remove-label needs-review');
    expect(log).toContain('--add-label needs-human');
    expect(log).toContain('--remove-label agent-running');
    expect(log).toContain(`--field Status --value ${READY_STATUS}`);
    expect(log).toContain('issue comment 777');
  });

  it('reports needs-human=false when the recovery block itself fails', () => {
    expect(() => run('board.mjs', ['pr', '777', 'https://github.com/sensocc/Cyberparkour-Game/pull/99'], {
      failOn: ['--field Status --value Review', '--add-label needs-human'],
    })).toThrow();
    const log = readFileSync(logPath, 'utf8');
    expect(log).toContain('partial recovery');
    expect(log).toContain('needs-human=false');
    expect(log).toContain('run board.mjs release 777');
  });

  it('describes partial recovery accurately when the Ready status move also fails', () => {
    expect(() => run('board.mjs', ['pr', '777', 'https://github.com/sensocc/Cyberparkour-Game/pull/99'], {
      failOn: '--field Status',
    })).toThrow();
    const log = readFileSync(logPath, 'utf8');
    expect(log).toContain('--add-label needs-human');
    expect(log).toContain('--remove-label agent-running');
    expect(log).toContain('partial recovery');
    expect(log).toContain('run board.mjs release 777');
  });

  it('fails when release cannot remove the durable agent-running lock', () => {
    expect(() => run('board.mjs', ['release', '777', 'needs a human'], {
      failOn: '--remove-label agent-running',
    })).toThrow();
  });

  it('blocks the card with needs-human and drops the lock before releasing to Ready to be Taken', () => {
    const log = run('board.mjs', ['release', '777', 'needs a human'], {});
    const lines = log.trim().split('\n');
    const block = lines.findIndex((line) => line.includes('--add-label needs-human'));
    const unlock = lines.findIndex((line) => line.includes('--remove-label agent-running'));
    const ready = lines.findIndex((line) => line.includes(`--field Status --value ${READY_STATUS}`));
    expect(block).toBeGreaterThanOrEqual(0);
    expect(unlock).toBeGreaterThan(block);
    expect(ready).toBeGreaterThan(unlock);
  });

  it('creates a follow-up issue with labels and board fields', () => {
    const bodyFile = join(temp, 'follow-up.md');
    writeFileSync(bodyFile, '## Description\nPatch the thing.\n\n## Acceptance Criteria\n- [ ] It is patched\n');
    const log = run('board.mjs', ['follow-up', 'Patch the thing carefully', 'Online', 'M', bodyFile], {
      allIssues: [],
      createdIssueUrl: 'https://github.com/sensocc/Cyberparkour-Game/issues/888',
    });
    expect(log).toContain('issue create');
    expect(log).toContain('--title Patch the thing carefully');
    expect(log).toContain('--label from-review');
    expect(log).toContain('project item-add');
    expect(log).toContain('--field Work Type --value Online');
    expect(log).toContain('--field Effort --value M');
    expect(log).toContain('--field Status --value To-Do');
  });

  it('rejects a follow-up body without acceptance criteria', () => {
    const bodyFile = join(temp, 'bad-follow-up.md');
    writeFileSync(bodyFile, '## Description\nNo criteria here.\n');
    expect(() => run('board.mjs', ['follow-up', 'Patch the thing carefully', 'Online', 'M', bodyFile], { allIssues: [] })).toThrow();
  });

  it('rejects a follow-up body without a Description heading', () => {
    const bodyFile = join(temp, 'bad-follow-up-2.md');
    writeFileSync(bodyFile, '## Acceptance Criteria\n- [ ] Something\n');
    expect(() => run('board.mjs', ['follow-up', 'Patch the thing carefully', 'Online', 'M', bodyFile], { allIssues: [] })).toThrow();
  });

  it('rejects an unknown work type or effort', () => {
    const bodyFile = join(temp, 'good-follow-up.md');
    writeFileSync(bodyFile, '## Description\nThing.\n\n## Acceptance Criteria\n- [ ] Done\n');
    expect(() => run('board.mjs', ['follow-up', 'Patch the thing carefully', 'Bogus', 'M', bodyFile], { allIssues: [] })).toThrow();
    expect(() => run('board.mjs', ['follow-up', 'Patch the thing carefully', 'QoL', 'XXL', bodyFile], { allIssues: [] })).toThrow();
  });

  it('skips a duplicate follow-up title', () => {
    const bodyFile = join(temp, 'dup-follow-up.md');
    writeFileSync(bodyFile, '## Description\nThing.\n\n## Acceptance Criteria\n- [ ] Done\n');
    const log = run('board.mjs', ['follow-up', 'Patch the thing carefully', 'Online', 'M', bodyFile], {
      allIssues: [{ number: 41, title: 'Patch The Thing Carefully!', url: 'https://github.com/sensocc/Cyberparkour-Game/issues/41' }],
    });
    expect(log).toContain('issue list --repo');
    expect(log).not.toContain('issue create --repo');
    expect(log).not.toContain('project item-add');
  });

  it('moves a closed card and syncs an unboarded follow-up in one reconcile pass', () => {
    const log = run('board.mjs', ['reconcile'], {
      runningAll: [{ number: 777, state: 'CLOSED', title: 'Closed task' }],
      reviewAll: [],
      fromReview: [{
        number: 888,
        title: 'Follow-up issue',
        url: 'https://github.com/sensocc/Cyberparkour-Game/issues/888',
        body: '## Description\nThing.\n\n<!-- board:type=QoL;effort=S -->',
      }],
      items: [],
    });
    expect(log).toContain('--field Status --value Done');
    expect(log).toContain('--remove-label agent-running');
    expect(log).toContain('--remove-label needs-review');
    expect(log).toContain('project item-add 1 --owner sensocc --url https://github.com/sensocc/Cyberparkour-Game/issues/888');
    expect(log).toContain('--field Status --value To-Do');
  });

  it('fills only missing fields on an existing no-status follow-up card', () => {
    const log = run('board.mjs', ['reconcile'], {
      runningAll: [],
      reviewAll: [],
      fromReview: [{
        number: 888,
        title: 'Follow-up issue',
        url: 'https://github.com/sensocc/Cyberparkour-Game/issues/888',
        body: '## Description\nThing with no metadata marker.',
      }],
      items: [{
        id: 'PVTI_888',
        status: undefined,
        effort: 'L',
        'Work Type': 'Graphics',
        content: { number: 888 },
      }],
    });
    expect(log).not.toContain('project item-add');
    expect(log).not.toContain('--field Work Type');
    expect(log).not.toContain('--field Effort');
    expect(log).toContain('--field Status --value To-Do');
  });

  it('does not touch a from-review issue that already has a board column', () => {
    const log = run('board.mjs', ['reconcile'], {
      runningAll: [],
      reviewAll: [],
      fromReview: [{
        number: 888,
        title: 'Follow-up issue',
        url: 'https://github.com/sensocc/Cyberparkour-Game/issues/888',
        body: '## Description\nThing.\n\n<!-- board:type=QoL;effort=S -->',
      }],
      items: [{ id: 'PVTI_888', status: 'Review', content: { number: 888 } }],
    });
    expect(log).not.toContain('project item-add');
    expect(log).not.toContain('project item-edit');
  });

  it('skips the from-review sync when the board listing hits its cap', () => {
    const items = Array.from({ length: 1000 }, (_, index) => ({
      id: `PVTI_${index}`,
      status: 'Done',
      content: { number: 2000 + index },
    }));
    const log = run('board.mjs', ['reconcile'], {
      runningAll: [],
      reviewAll: [],
      fromReview: [{
        number: 888,
        title: 'Follow-up issue',
        url: 'https://github.com/sensocc/Cyberparkour-Game/issues/888',
        body: '## Description\nThing.\n\n<!-- board:type=QoL;effort=S -->',
      }],
      items,
    });
    expect(log).not.toContain('project item-add');
    expect(log).not.toContain('project item-edit');
  });

  it('syncs a from-review issue that the CI workflow could not add to the board', () => {
    const log = run('board.mjs', ['reconcile'], {
      runningAll: [],
      reviewAll: [],
      fromReview: [{
        number: 888,
        title: 'Follow-up issue',
        url: 'https://github.com/sensocc/Cyberparkour-Game/issues/888',
        body: '## Description\nThing.\n\n<!-- board:type=QoL;effort=S -->',
      }],
      items: [],
    });
    expect(log).toContain('project item-add 1');
    expect(log).toContain('issues/888');
    expect(log).toContain('--field Work Type --value QoL');
    expect(log).toContain('--field Effort --value S');
    expect(log).toContain('--field Status --value To-Do');
  });
});
