#!/usr/bin/env node
/**
 * Turns the reviewer's structured result into GitHub state:
 *
 *  - posts a pull-request review whose findings are inline comments on the diff lines
 *    (unanchored findings still appear in the summary),
 *  - files valid out-of-scope findings as issues labelled `from-review` and adds them to
 *    the Project board in To-Do with Work Type and Effort set.
 *
 * Usage:
 *   node tools/agent/review-result.mjs --repo <owner/repo> --pr <number> \
 *     --result <file> [--diff <file>]
 *
 * Expected result JSON:
 *   {
 *     "summary": "...",
 *     "verdict": "APPROVE" | "REQUEST CHANGES",
 *     "comments": [{ "path": "src/x.ts", "line": 12, "severity": "high", "body": "..." }],
 *     "follow_ups": [{
 *       "title": "...", "type": "QoL", "effort": "M",
 *       "description": "...", "acceptance_criteria": ["..."]
 *     }]
 *   }
 *
 * If the model wrapped the JSON in prose or fences, the first {...} block is used.
 * If no valid JSON is found, the raw text is posted as a review comment (never lost).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  WORK_TYPE_SET,
  EFFORT_SET,
  boardMeta,
  normalizeTitle,
} from './common.mjs';

const PROJECT = 1;
const FROM_REVIEW = 'from-review';
const MAX_FOLLOW_UPS = 3;

function gh(args, input) {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch (error) {
    const stderr = String(error.stderr ?? '').trim();
    throw new Error(`${error.message}${stderr ? ` :: ${stderr}` : ''}`);
  }
}

function arg(name, fallback = null) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

/** Pulls the first JSON object out of model text, tolerating fences and prose. */
export function extractJson(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const candidates = [];
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) candidates.push(trimmed);
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      // A plausible reviewer result has at least one known field; `{}` or unrelated
      // JSON in prose must fall back to raw text instead of posting a bogus verdict.
      const hasShape = ['summary', 'verdict', 'comments', 'follow_ups']
        .some((key) => Object.prototype.hasOwnProperty.call(parsed, key));
      if (hasShape) return parsed;
    } catch {
      // try the next shape
    }
  }
  return null;
}

/** Maps each file in a unified diff to the RIGHT-side line numbers present in its hunks. */
export function parseDiffLines(diffText) {
  const linesByPath = new Map();
  let currentPath = null;
  let newLine = 0;
  let inHunk = false;
  for (const raw of String(diffText ?? '').split('\n')) {
    if (raw.startsWith('diff --git')) {
      inHunk = false;
      continue;
    }
    if (!inHunk && raw.startsWith('+++ ')) {
      let path = raw.slice(4).trim();
      if (path.startsWith('"') && path.endsWith('"')) {
        path = path.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
      path = path.replace(/^b\//, '');
      currentPath = path === '/dev/null' ? null : path;
      inHunk = false;
      if (currentPath && !linesByPath.has(currentPath)) linesByPath.set(currentPath, new Set());
      continue;
    }
    if (!inHunk && raw.startsWith('--- ')) continue;
    if (raw.startsWith('@@')) {
      const match = /\+(\d+)(?:,\d+)?/.exec(raw);
      if (match && currentPath) {
        newLine = Number(match[1]);
        inHunk = true;
      }
      continue;
    }
    if (!inHunk || !currentPath) continue;
    if (raw.startsWith('+')) {
      linesByPath.get(currentPath)?.add(newLine);
      newLine += 1;
    } else if (raw.startsWith(' ')) {
      linesByPath.get(currentPath)?.add(newLine);
      newLine += 1;
    } else if (raw.startsWith('-')) {
      // deleted line: no new-file line number
    } else if (raw.startsWith('\\')) {
      // "\ No newline at end of file"
    } else {
      inHunk = false;
    }
  }
  return linesByPath;
}

function normalizeResult(raw) {
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const verdict = String(raw.verdict ?? '').trim().toUpperCase() === 'APPROVE'
    ? 'APPROVE'
    : 'REQUEST CHANGES';
  const comments = Array.isArray(raw.comments) ? raw.comments : [];
  let followUps = Array.isArray(raw.follow_ups) ? raw.follow_ups : [];
  if (followUps.length > MAX_FOLLOW_UPS) {
    console.log(`review-result: capped follow_ups at ${MAX_FOLLOW_UPS} (received ${followUps.length})`);
    followUps = followUps.slice(0, MAX_FOLLOW_UPS);
  }
  return { summary, verdict, comments, followUps };
}

function buildFollowUpBody(followUp) {
  const description = String(followUp.description ?? '').trim();
  const criteria = Array.isArray(followUp.acceptance_criteria)
    ? followUp.acceptance_criteria.map((item) => String(item).trim()).filter(Boolean)
    : [];
  if (!description || criteria.length === 0) return null;
  const bodyLines = [
    '## Description',
    description,
    '',
    '## Acceptance Criteria',
    ...criteria.map((item) => `- [ ] ${item.replace(/^- \[ \]\s*/, '')}`),
  ];
  return bodyLines.join('\n');
}

export function validateFollowUp(followUp) {
  const title = String(followUp?.title ?? '').trim();
  const type = String(followUp?.type ?? '').trim();
  const effort = String(followUp?.effort ?? '').trim();
  if (title.length < 10) return null;
  if (!WORK_TYPE_SET.has(type) || !EFFORT_SET.has(effort)) return null;
  const body = buildFollowUpBody(followUp);
  if (!body) return null;
  return { title, type, effort, body };
}

function postReview(repo, pr, summary, verdict, comments) {
  const inline = comments.map((comment) => ({
    path: String(comment.path).trim(),
    line: Number(comment.line),
    side: 'RIGHT',
    body: `**${String(comment.severity ?? 'medium').trim().toLowerCase()}** — ${String(comment.body).trim()}`,
  }));

  const bodySections = [`## OpenCode Review\n\n**Verdict:** ${verdict}`];
  if (summary) bodySections.push(summary);
  let body = bodySections.join('\n\n');
  if (body.length > 60000) body = `${body.slice(0, 59900)}\n\n(truncated)`;

  if (inline.length === 0) {
    gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ body, event: 'COMMENT' }));
    return { inline: 0 };
  }

  try {
    gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ body, event: 'COMMENT', comments: inline }));
    return { inline: inline.length };
  } catch (error) {
    // An invalid line/commit makes the whole review fail; keep the findings in the summary.
    console.log(`::warning::inline review rejected; falling back to summary: ${String(error.message).split('\n')[0]}`);
    const listed = inline.map((comment) => `- \`${comment.path}:${comment.line}\` ${comment.body}`);
    const fallback = `${body}\n\n### Inline comments (posted in body because GitHub rejected the anchors)\n\n${listed.join('\n')}`;
    gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ body: fallback.slice(0, 60000), event: 'COMMENT' }));
    return { inline: 0 };
  }
}

function fileFollowUps(repo, owner, followUps) {
  const valid = [];
  const rejected = [];
  for (const followUp of followUps) {
    const validated = validateFollowUp(followUp);
    if (validated) valid.push(validated);
    else rejected.push(String(followUp?.title ?? '(untitled)'));
  }
  if (valid.length === 0) return { created: [], skipped: [], rejected };
  let existing = [];
  try {
    existing = JSON.parse(gh([
      'issue', 'list', '--repo', repo, '--state', 'all', '--limit', '500',
      '--json', 'number,title,url',
    ]));
  } catch {
    existing = [];
  }
  const titles = new Map(existing.map((issue) => [normalizeTitle(issue.title), issue]));

  try {
    gh(['label', 'create', FROM_REVIEW, '--repo', repo, '--color', '1d76db',
      '--description', 'Follow-up created from a pull-request review', '--force']);
  } catch {
    // label may already exist or the token may not allow it; issue creation still tries
  }

  const created = [];
  const skipped = [];
  for (const followUp of valid) {
    const key = normalizeTitle(followUp.title);
    const duplicate = titles.get(key);
    if (duplicate) {
      console.log(`::warning::follow-up already exists (#${duplicate.number}): ${followUp.title}`);
      skipped.push({ ...followUp, existingNumber: duplicate.number, existingUrl: duplicate.url });
      continue;
    }
    const body = `${followUp.body}\n\n${boardMeta(followUp.type, followUp.effort)}\n`;
    let url;
    try {
      url = gh([
        'issue', 'create', '--repo', repo,
        '--title', followUp.title,
        '--body', body,
        '--label', FROM_REVIEW,
      ]);
    } catch (error) {
      console.log(`review-result: could not create follow-up "${followUp.title}": ${String(error.message).split('\n')[0]}`);
      continue;
    }
    const match = url.match(/\/issues\/(\d+)$/);
    const number = match ? Number(match[1]) : null;
    titles.set(key, { number, title: followUp.title, url });
    console.log(`review-result: created follow-up #${number ?? '?'} ${url}`);

    if (number) {
      try {
        gh(['project', 'item-add', String(PROJECT), '--owner', owner, '--url', url, '--format', 'json']);
        gh(['project', 'item-edit', String(PROJECT), '--owner', owner, '--url', url,
          '--field', 'Work Type', '--value', followUp.type]);
        gh(['project', 'item-edit', String(PROJECT), '--owner', owner, '--url', url,
          '--field', 'Effort', '--value', followUp.effort]);
        gh(['project', 'item-edit', String(PROJECT), '--owner', owner, '--url', url,
          '--field', 'Status', '--value', 'To-Do']);
        console.log(`review-result: #${number} added to the board in To-Do [${followUp.type}/${followUp.effort}]`);
      } catch (error) {
        console.log(`::warning::#${number} not added to board from CI (reconcile will sync): ${String(error.message).split('\n')[0]}`);
      }
    }
    created.push({ number, url, ...followUp });
  }
  return { created, skipped, rejected };
}

function main() {
  const repo = arg('--repo');
  const owner = String(arg('--owner', String(repo ?? '').split('/')[0]));
  const pr = arg('--pr');
  const resultFile = arg('--result');
  const diffFile = arg('--diff');
  if (!repo || !pr || !resultFile) {
    throw new Error('usage: review-result.mjs --repo <owner/repo> --pr <number> --result <file> [--diff <file>]');
  }
  const rawText = readFileSync(resultFile, 'utf8');
  const parsed = extractJson(rawText);
  if (!parsed) {
    console.log('::warning::reviewer output was not valid JSON; posting raw text (no inline comments or follow-ups)');
    const body = rawText.trim() || 'Review produced no output.';
    gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ body: body.slice(0, 60000), event: 'COMMENT' }));
    console.log('review-result: result was not JSON; posted raw text as review summary');
    return;
  }

  const { summary, verdict, comments, followUps } = normalizeResult(parsed);
  const diffValid = diffFile ? parseDiffLines(readFileSync(diffFile, 'utf8')) : null;
  const usableComments = [];
  const dropped = [];
  for (const comment of comments) {
    const body = String(comment?.body ?? '').trim();
    if (!body) continue;
    const path = String(comment?.path ?? '').trim();
    const line = Number(comment?.line);
    const severity = String(comment?.severity ?? 'medium').trim().toLowerCase();
    if (!path || !Number.isInteger(comment?.line ?? NaN) || !Number.isInteger(line)) {
      dropped.push(`- \`${path || '(no path)'}:${Number.isInteger(line) ? line : '?'}\` — [${severity}] ${body}`);
      continue;
    }
    if (diffValid) {
      const validLines = diffValid.get(path);
      if (!validLines || !validLines.has(line)) {
        dropped.push(`- \`${path}:${line}\` — [${severity}] ${body}`);
        continue;
      }
    }
    usableComments.push(comment);
  }

  const followUpResult = fileFollowUps(repo, owner, followUps);
  const noteLines = [];
  if (followUpResult.created.length > 0) {
    noteLines.push('### Follow-ups filed', ...followUpResult.created.map((item) => `- #${item.number} ${item.title}`));
  }
  if (followUpResult.skipped.length > 0) {
    noteLines.push(
      '### Follow-ups already tracked',
      ...followUpResult.skipped.map((item) => `- #${item.existingNumber} ${item.title}`),
    );
  }
  if (followUpResult.rejected.length > 0) {
    noteLines.push(
      '### Follow-ups not filed',
      ...followUpResult.rejected.map((title) => `- ${title} (needs title >= 10 chars, a valid type/effort and acceptance criteria)`),
    );
  }
  if (dropped.length > 0) {
    noteLines.push('### Findings not on changed lines', ...dropped);
    console.log(`review-result: moved ${dropped.length} finding(s) to the summary (not on diff lines)`);
  }
  const finalSummary = [summary, ...noteLines].filter(Boolean).join('\n\n');

  const posted = postReview(repo, pr, finalSummary, verdict, usableComments);
  console.log(`review-result: posted review (${verdict}), ${posted.inline} inline comment(s)`);
  console.log(`review-result: follow-ups created ${followUpResult.created.length}, skipped ${followUpResult.skipped.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(String(error?.message ?? error).split('\n')[0]);
    process.exit(1);
  }
}
