/**
 * Official Copilot Code Review plugin output -> inline PR review comments.
 *
 * Exercised through `tools/agent/copilot-review-result.mjs` with a fake `gh`.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

let temp = '';
let logPath = '';
let payloadPath = '';
let scenarioPath = '';

const DIFF = `diff --git a/src/x.ts b/src/x.ts
--- a/src/x.ts
+++ b/src/x.ts
@@ -1,4 +1,5 @@
 line one
-line removed
+line two added
 line three
 line four
`;

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, args.join(' ') + '\\n');
if (args[0] === 'api' && String(args[1]).includes('/reviews')) {
  const stdin = fs.readFileSync(0, 'utf8');
  if (scenario.rejectInline && JSON.parse(stdin).comments) {
    process.stderr.write('HTTP 422 Review POST failed');
    process.exit(1);
  }
  fs.writeFileSync(process.env.FAKE_REVIEW_PAYLOAD, stdin);
  process.stdout.write(JSON.stringify({ id: 500 }));
  process.exit(0);
}
process.exit(0);
`;

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'cyberparkour-copilot-review-'));
  logPath = join(temp, 'gh.log');
  payloadPath = join(temp, 'review-payload.json');
  scenarioPath = join(temp, 'scenario.json');
  const fake = join(temp, 'gh');
  writeFileSync(fake, FAKE_GH);
  chmodSync(fake, 0o755);
});

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function run(resultText: string, diffText = DIFF, scenario: unknown = {}): { log: string; payload: any } {
  const resultFile = join(temp, 'review.md');
  const diffFile = join(temp, 'pr.diff');
  writeFileSync(resultFile, resultText);
  writeFileSync(diffFile, diffText);
  writeFileSync(logPath, '');
  writeFileSync(payloadPath, '{}');
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  execFileSync(
    process.execPath,
    [
      join(repoRoot, 'tools/agent/copilot-review-result.mjs'),
      '--repo', 'sensocc/Cyberparkour-Game',
      '--pr', '42',
      '--commit', 'abc123def',
      '--result', resultFile,
      '--diff', diffFile,
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, PATH: `${temp}:${process.env.PATH ?? ''}`, FAKE_GH_LOG: logPath, FAKE_REVIEW_PAYLOAD: payloadPath, FAKE_GH_SCENARIO: scenarioPath },
    },
  );
  return {
    log: readFileSync(logPath, 'utf8'),
    payload: JSON.parse(readFileSync(payloadPath, 'utf8')),
  };
}

describe('copilot-review-result', () => {
  it('posts official review_findings as inline comments with suggestion blocks', () => {
    const output = `<review_findings>
{"findings":[{"file_location":"src/x.ts","start_line":2,"end_line":2,"comment_type":"bug","severity":"critical","fixed":false,"comment_content":"The new line is wrong.","suggested_fix":"const fixed = true;","fix_start_line":2,"fix_end_line":2}],"reviewed_changes":{"src/x.ts":"Changes the value."}}
</review_findings>`;
    const { log, payload } = run(output);
    expect(log).toContain('repos/sensocc/Cyberparkour-Game/pulls/42/reviews');
    expect(payload.event).toBe('COMMENT');
    expect(payload.commit_id).toBe('abc123def');
    expect(payload.body).toContain('Official GitHub Copilot Code Review plugin reported **1 finding(s)**');
    expect(payload.comments).toHaveLength(1);
    expect(payload.comments[0]).toMatchObject({
      path: 'src/x.ts',
      line: 2,
      side: 'RIGHT',
    });
    expect(payload.comments[0].body).toContain('**critical · bug** — The new line is wrong.');
    expect(payload.comments[0].body).toContain('```suggestion\nconst fixed = true;\n```');
  });

  it('moves findings whose lines are not in the diff into the summary', () => {
    const output = `<review_findings>
{"findings":[{"file_location":"src/x.ts","start_line":99,"end_line":99,"comment_type":"bug","severity":"moderate","fixed":false,"comment_content":"Outside the diff.","fix_skip_reason":"requires_broader_context"}],"reviewed_changes":{}}
</review_findings>`;
    const { payload } = run(output);
    expect(payload.comments).toBeUndefined();
    expect(payload.body).toContain('Findings not on changed lines');
    expect(payload.body).toContain('src/x.ts:99');
    expect(payload.body).toContain('Outside the diff.');
  });

  it('falls back to raw text when the plugin output is not structured', () => {
    const { payload } = run('Review failed: model unavailable');
    expect(payload.body).toContain('Review failed: model unavailable');
    expect(payload.comments).toBeUndefined();
  });

  it('anchors a suggestion to fix_start_line/fix_end_line when that range differs', () => {
    const output = `<review_findings>{"findings":[{"file_location":"src/x.ts","start_line":2,"end_line":2,"comment_type":"bug","severity":"moderate","fixed":false,"comment_content":"Replace both lines.","suggested_fix":"line two fixed\\nline three fixed","fix_start_line":2,"fix_end_line":3}],"reviewed_changes":{}}</review_findings>`;
    const { payload } = run(output);
    expect(payload.comments[0]).toMatchObject({ path: 'src/x.ts', line: 3, start_line: 2 });
    expect(payload.comments[0].body).toContain('```suggestion\nline two fixed\nline three fixed\n```');
  });

  it('keeps an empty suggested_fix as a deletion block and preserves incomplete reviews', () => {
    const output = `<review_findings>{"findings":[{"file_location":"src/x.ts","start_line":2,"end_line":2,"comment_type":"bug","severity":"nit","fixed":false,"comment_content":"Delete this line.","suggested_fix":""}],"incomplete":"three files could not be read","reviewed_changes":{}}</review_findings>`;
    const { payload } = run(output);
    expect(payload.comments[0].body).toContain('```suggestion\n\n```');
    expect(payload.body).toContain('**Review incomplete:** three files could not be read');
  });

  it('parses the real report after prose that mentions the review_findings tag', () => {
    const output = `## Overview
Posts its \`<review_findings>\` block later.

<review_findings>{"findings":[{"file_location":"src/x.ts","start_line":2,"end_line":2,"comment_type":"bug","severity":"moderate","fixed":false,"comment_content":"Real finding."}],"reviewed_changes":{"src/x.ts":"changed"}}</review_findings>`;
    const { payload } = run(output);
    expect(payload.comments).toHaveLength(1);
    expect(payload.comments[0].body).toContain('Real finding.');
  });

  it('keeps a finding inline without its suggestion when the fix range is outside the diff', () => {
    const output = `<review_findings>{"findings":[{"file_location":"src/x.ts","start_line":2,"end_line":2,"comment_type":"bug","severity":"moderate","fixed":false,"comment_content":"Range is outside.","suggested_fix":"line two fixed","fix_start_line":2,"fix_end_line":9}],"reviewed_changes":{}}</review_findings>`;
    const { payload } = run(output);
    expect(payload.comments).toHaveLength(1);
    expect(payload.comments[0]).toMatchObject({ path: 'src/x.ts', line: 2 });
    expect(payload.comments[0].body).toContain('Suggested fix omitted');
    expect(payload.comments[0].body).not.toContain('```suggestion');
  });

  it('re-posts inline findings in the review body when GitHub rejects anchors', () => {
    const output = `<review_findings>{"findings":[{"file_location":"src/x.ts","start_line":2,"end_line":2,"comment_type":"bug","severity":"critical","fixed":false,"comment_content":"Inline finding.","fix_skip_reason":"other"}],"reviewed_changes":{}}</review_findings>`;
    const { payload } = run(output, DIFF, { rejectInline: true });
    expect(payload.comments).toBeUndefined();
    expect(payload.body).toContain('Inline comments (posted in body because GitHub rejected the anchors)');
    expect(payload.body).toContain('src/x.ts:2');
    expect(payload.body).toContain('Inline finding.');
  });
});
