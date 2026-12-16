/**
 * The reviewer's structured result -> inline PR comments and follow-up issues.
 *
 * Exercised through `tools/agent/review-result.mjs` with a fake `gh`.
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
let payloadPath = '';
let patchPath = '';

const DIFF = `diff --git a/src/x.ts b/src/x.ts
--- a/src/x.ts
+++ b/src/x.ts
@@ -1,4 +1,5 @@
 line one
-line removed
+line two added
 line three
+++ line four starts with plus content
 line five
diff --git a/src/y.ts b/src/y.ts
--- a/src/y.ts
+++ b/src/y.ts
@@ -10,1 +10,3 @@
 context ten
+eleven added
+twelve added
`;

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8'));
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(process.env.FAKE_GH_LOG, line + '\\n');
log(args.join(' '));
if (args[0] === 'api' && String(args[1]).includes('/reviews/') && /[0-9]+$/.test(String(args[1]))) {
  const stdin = fs.readFileSync(0, 'utf8');
  if (scenario.failPut) {
    process.stderr.write('HTTP 500 Put failed');
    process.exit(1);
  }
  fs.writeFileSync(process.env.FAKE_REVIEW_PATCH, stdin);
  process.stdout.write('{}');
  process.exit(0);
}
if (args[0] === 'api' && String(args[1]).includes('/reviews')) {
  const stdin = fs.readFileSync(0, 'utf8');
  if (scenario.failReviews || (scenario.rejectInline && JSON.parse(stdin).comments)) {
    process.stderr.write('HTTP 422 Review POST failed');
    process.exit(1);
  }
  fs.writeFileSync(process.env.FAKE_REVIEW_PAYLOAD, stdin);
  process.stdout.write(JSON.stringify({ id: 500 }));
  process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'list') {
  process.stdout.write(JSON.stringify(scenario.issues ?? []));
  process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'create') {
  process.stdout.write(scenario.createdIssueUrl ?? 'https://github.com/sensocc/Cyberparkour-Game/issues/999');
  process.exit(0);
}
if (args[0] === 'project' && args[1] === 'item-add') {
  process.stdout.write(JSON.stringify({ id: 'PVTI_new' }));
  process.exit(0);
}
process.exit(0);
`;

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'cyberparkour-review-'));
  scenarioPath = join(temp, 'scenario.json');
  logPath = join(temp, 'gh.log');
  payloadPath = join(temp, 'review-payload.json');
  patchPath = join(temp, 'review-patch.json');
  const fake = join(temp, 'gh');
  writeFileSync(fake, FAKE_GH);
  chmodSync(fake, 0o755);
});

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function run(resultText: string, scenario: unknown = {}, commit: string | null = 'abc123def', diffText = DIFF): { log: string; payload: any; patch: any; stdout: string } {
  const resultFile = join(temp, 'result.md');
  const diffFile = join(temp, 'pr.diff');
  writeFileSync(resultFile, resultText);
  writeFileSync(diffFile, diffText);
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, '');
  writeFileSync(payloadPath, '{}');
  writeFileSync(patchPath, '{}');
  const args = [
    join(repoRoot, 'tools/agent/review-result.mjs'),
    '--repo', 'sensocc/Cyberparkour-Game',
    '--pr', '42',
    '--result', resultFile,
    '--diff', diffFile,
  ];
  if (commit) args.push('--commit', commit);
  const stdout = execFileSync(process.execPath, args, {
    cwd: repoRoot,
    env: {
      ...process.env,
      PATH: `${temp}:${process.env.PATH ?? ''}`,
      FAKE_GH_SCENARIO: scenarioPath,
      FAKE_GH_LOG: logPath,
      FAKE_REVIEW_PAYLOAD: payloadPath,
      FAKE_REVIEW_PATCH: patchPath,
    },
    encoding: 'utf8',
  });
  return {
    log: readFileSync(logPath, 'utf8'),
    payload: JSON.parse(readFileSync(payloadPath, 'utf8')),
    patch: JSON.parse(readFileSync(patchPath, 'utf8')),
    stdout,
  };
}

const VALID = JSON.stringify({
  summary: 'Looks mostly right.',
  verdict: 'REQUEST CHANGES',
  comments: [
    { path: 'src/x.ts', line: 4, severity: 'high', body: 'This added line has a bug.' },
    { path: 'src/x.ts', line: 99, severity: 'low', body: 'Not in the diff.' },
    { path: 'src/other.ts', line: 1, severity: 'low', body: 'File not in the diff.' },
    { path: 'src/y.ts', line: 12, severity: 'medium', body: 'Second file hunk.' },
  ],
  follow_ups: [
    {
      title: 'Handle the follow-up case',
      type: 'Online',
      effort: 'S',
      description: 'The out-of-scope gap described.',
      acceptance_criteria: ['A measurable outcome', 'A regression test'],
    },
  ],
});

describe('review-result', () => {
  it('posts inline comments on changed lines across files and moves invalid anchors into the summary', () => {
    const { payload } = run(VALID);
    expect(payload.event).toBe('COMMENT');
    expect(payload.commit_id).toBe('abc123def');
    expect(payload.comments).toHaveLength(2);
    expect(payload.comments[0]).toMatchObject({ path: 'src/x.ts', line: 4, side: 'RIGHT' });
    expect(payload.comments[0].body).toContain('**high**');
    expect(payload.comments[1]).toMatchObject({ path: 'src/y.ts', line: 12, side: 'RIGHT' });
    expect(payload.body).toContain('Looks mostly right.');
    expect(payload.body).toContain('Not in the diff.');
    expect(payload.body).toContain('File not in the diff.');
    expect(payload.body).toContain('Findings not on changed lines');
  });

  it('files a follow-up issue labelled from-review and puts it on the board in To-Do', () => {
    const { log } = run(VALID, { issues: [] });
    expect(log).toContain('--title Handle the follow-up case');
    expect(log).toContain('--label from-review');
    expect(log).toContain('Acceptance Criteria');
    expect(log).toContain('project item-add');
    expect(log).toContain('--field Work Type --value Online');
    expect(log).toContain('--field Effort --value S');
    expect(log).toContain('--field Status --value To-Do');
  });

  it('skips duplicate follow-up titles after normalizing punctuation and case and lists them in the summary', () => {
    const { log, patch } = run(VALID, {
      issues: [{ number: 5, title: 'handle the follow-up case!', url: 'https://github.com/sensocc/Cyberparkour-Game/issues/5' }],
    });
    expect(log).not.toContain('issue create --repo');
    expect(log).toContain('--method PUT');
    expect(patch.body).toContain('Follow-ups already tracked');
    expect(patch.body).toContain('#5 Handle the follow-up case');
  });

  it('falls back to raw text when prose contains an empty or unrelated JSON object', () => {
    const { payload } = run('My findings are in this sentence { } and more prose.');
    expect(payload.body).toContain('My findings are in this sentence { } and more prose.');
  });

  it('moves a comment with a missing line number into the summary', () => {
    const result = JSON.stringify({
      summary: 'check',
      verdict: 'REQUEST CHANGES',
      comments: [{ path: 'src/x.ts', body: 'No line number here.' }],
      follow_ups: [],
    });
    const { payload } = run(result);
    expect(payload.comments).toBeUndefined();
    expect(payload.body).toContain('No line number here.');
  });

  it('caps follow-ups at three per run after validation and lists the capped ones', () => {
    const followUps = Array.from({ length: 5 }, (_, index) => ({
      title: `Follow-up number ${index} with enough title length`,
      type: 'QoL',
      effort: 'S',
      description: 'Something out of scope.',
      acceptance_criteria: ['Done'],
    }));
    followUps.unshift({ title: 'Bad', type: 'QoL', effort: 'S', description: 'Invalid title too short.', acceptance_criteria: ['Done'] });
    const result = JSON.stringify({ summary: 'ok', verdict: 'APPROVE', comments: [], follow_ups: followUps });
    const { log, patch } = run(result, { issues: [] });
    expect((log.match(/issue create --repo/g) ?? []).length).toBe(3);
    expect(log).toContain('--method PUT');
    expect(patch.body).toContain('Follow-ups not filed');
    expect(patch.body).toContain('cap of 3 follow-ups per run');
    expect(patch.body).toContain('Follow-up number 4');
  });

  it('accepts a numeric-string line number for an inline anchor', () => {
    const result = JSON.stringify({
      summary: 'ok',
      verdict: 'REQUEST CHANGES',
      comments: [{ path: 'src/x.ts', line: '4', severity: 'low', body: 'String line.' }],
      follow_ups: [],
    });
    const { payload } = run(result);
    expect(payload.comments).toHaveLength(1);
    expect(payload.comments[0].line).toBe(4);
  });

  it('falls back to body comments when GitHub rejects inline anchors', () => {
    const { log, payload } = run(VALID, { issues: [], rejectInline: true });
    const posts = log.split('\n').filter((line) => line.includes('/pulls/42/reviews') && line.includes('--method POST'));
    expect(posts).toHaveLength(2);
    expect(payload.comments).toBeUndefined();
    expect(payload.body).toContain('Inline comments (posted in body');
    expect(payload.body).toContain('This added line has a bug.');
  });

  it('does not file follow-ups when posting the review fails', () => {
    let failed = false;
    try {
      run(VALID, { issues: [], failReviews: true });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    const log = readFileSync(logPath, 'utf8');
    expect(log).toContain('pulls/42/reviews');
    expect(log).not.toContain('issue create --repo');
  });

  it('moves an anchor after a malformed diff line into the summary', () => {
    const badDiff = `diff --git a/src/x.ts b/src/x.ts
--- a/src/x.ts
+++ b/src/x.ts
@@ -1,2 +1,3 @@
 line one
(this line lost its leading space)
+line three
`;
    const result = JSON.stringify({
      summary: 'check',
      verdict: 'REQUEST CHANGES',
      comments: [{ path: 'src/x.ts', line: 3, severity: 'low', body: 'Dropped anchor.' }],
      follow_ups: [],
    });
    const { payload } = run(result, {}, 'abc123def', badDiff);
    expect(payload.comments).toBeUndefined();
    expect(payload.body).toContain('Dropped anchor.');
  });

  it('warns instead of failing when the follow-up note PUT fails', () => {
    const { log, stdout } = run(VALID, { issues: [], failPut: true });
    expect(log).toContain('--method PUT');
    expect(stdout).toContain('could not update the review body');
  });

  it('normalizes an unknown severity to medium', () => {
    const result = JSON.stringify({
      summary: 'check',
      verdict: 'REQUEST CHANGES',
      comments: [{ path: 'src/x.ts', line: 4, severity: 'super-bad', body: 'Severity test.' }],
      follow_ups: [],
    });
    const { payload } = run(result);
    expect(payload.comments[0].body).toContain('**medium**');
  });

  it('posts raw text when the result is not JSON', () => {
    const { payload } = run('These are my findings in prose.');
    expect(payload.body).toContain('These are my findings in prose.');
    expect(payload.comments).toBeUndefined();
  });

  it('posts an APPROVE verdict as an advisory COMMENT and allows omitting --commit', () => {
    const result = JSON.stringify({ summary: 'No findings.', verdict: 'APPROVE', comments: [], follow_ups: [] });
    const { payload } = run(result, {}, null);
    expect(payload.event).toBe('COMMENT');
    expect(payload.commit_id).toBeUndefined();
    expect(payload.body).toContain('**Verdict:** APPROVE');
  });

  it('treats a verdict other than exact APPROVE as REQUEST CHANGES', () => {
    const result = JSON.stringify({ summary: 'DO NOT APPROVE', verdict: 'DO NOT APPROVE', comments: [], follow_ups: [] });
    const { payload } = run(result);
    expect(payload.body).toContain('**Verdict:** REQUEST CHANGES');
  });

  it('drops a follow-up that has no acceptance criteria and lists it in the summary', () => {
    const result = JSON.stringify({
      summary: 'ok',
      verdict: 'APPROVE',
      comments: [],
      follow_ups: [{ title: 'Incomplete follow up', type: 'QoL', effort: 'S', description: 'x', acceptance_criteria: [] }],
    });
    const { log, patch } = run(result);
    expect(log).not.toContain('issue create --repo');
    expect(patch.body).toContain('Follow-ups not filed');
    expect(patch.body).toContain('Incomplete follow up');
  });
});
