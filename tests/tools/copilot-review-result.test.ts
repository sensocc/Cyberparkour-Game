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
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, args.join(' ') + '\\n');
if (args[0] === 'api' && String(args[1]).includes('/reviews')) {
  fs.writeFileSync(process.env.FAKE_REVIEW_PAYLOAD, fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify({ id: 500 }));
  process.exit(0);
}
process.exit(0);
`;

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'cyberparkour-copilot-review-'));
  logPath = join(temp, 'gh.log');
  payloadPath = join(temp, 'review-payload.json');
  const fake = join(temp, 'gh');
  writeFileSync(fake, FAKE_GH);
  chmodSync(fake, 0o755);
});

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function run(resultText: string, diffText = DIFF): { log: string; payload: any } {
  const resultFile = join(temp, 'review.md');
  const diffFile = join(temp, 'pr.diff');
  writeFileSync(resultFile, resultText);
  writeFileSync(diffFile, diffText);
  writeFileSync(logPath, '');
  writeFileSync(payloadPath, '{}');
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
      env: { ...process.env, PATH: `${temp}:${process.env.PATH ?? ''}`, FAKE_GH_LOG: logPath, FAKE_REVIEW_PAYLOAD: payloadPath },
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
});
