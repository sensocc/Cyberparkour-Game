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

function normalizeSeverity(value) {
  const normalized = String(value ?? 'medium').trim().toLowerCase();
  return ['high', 'medium', 'low'].includes(normalized) ? normalized : 'medium';
}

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
  const followUps = Array.isArray(raw.follow_ups) ? raw.follow_ups : [];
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

function postReview(repo, pr, summary, verdict, comments, commit) {
  const inline = comments.map((comment) => ({
    path: String(comment.path).trim(),
    line: Number(comment.line),
    side: 'RIGHT',
    body: `**${normalizeSeverity(comment.severity)}** — ${String(comment.body).trim()}`,
  }));

  const bodySections = [`## OpenCode Review\n\n**Verdict:** ${verdict}`];
  if (summary) bodySections.push(summary);
  let body = bodySections.join('\n\n');
  if (body.length > 60000) body = `${body.slice(0, 59900)}\n\n(truncated)`;

  const base = { body, event: 'COMMENT' };
  if (commit) base.commit_id = commit;

  if (inline.length === 0) {
    const response = gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify(base));
    return { inline: 0, reviewId: parseReviewId(response), body };
  }

  try {
    const response = gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ ...base, comments: inline }));
    return { inline: inline.length, reviewId: parseReviewId(response), body };
  } catch (error) {
    // An invalid line/commit makes the whole review fail; keep the findings in the summary.
    console.log(`::warning::inline review rejected; falling back to summary: ${String(error.message).split('\n')[0]}`);
    const listed = inline.map((comment) => `- \`${comment.path}:${comment.line}\` ${comment.body}`);
    const fallback = `${body}\n\n### Inline comments (posted in body because GitHub rejected the anchors)\n\n${listed.join('\n')}`.slice(0, 60000);
    const response = gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ ...base, body: fallback }));
    return { inline: 0, reviewId: parseReviewId(response), body: fallback };
  }
}

function parseReviewId(response) {
  try {
    const parsed = JSON.parse(response);
    return typeof parsed?.id === 'number' ? parsed.id : null;
  } catch {
    return null;
  }
}

function updateReviewBody(repo, pr, reviewId, body) {
  // Updating a submitted review is PUT, not PATCH.
  gh(['api', `repos/${repo}/pulls/${pr}/reviews/${reviewId}`, '--method', 'PUT', '--input', '-'],
    JSON.stringify({ body: body.slice(0, 60000) }));
}

function fileFollowUps(repo, owner, followUps) {
  const validated = [];
  const rejected = [];
  for (const raw of followUps) {
    const validatedOne = validateFollowUp(raw);
    if (validatedOne) validated.push(validatedOne);
    else rejected.push({
      title: String(raw?.title ?? '(untitled)'),
      reason: 'needs title >= 10 chars, a valid type/effort and acceptance criteria',
    });
  }
  const valid = validated.slice(0, MAX_FOLLOW_UPS);
  for (const extra of validated.slice(MAX_FOLLOW_UPS)) {
    rejected.push({ title: extra.title, reason: `cap of ${MAX_FOLLOW_UPS} follow-ups per run` });
  }
  if (valid.length === 0) return { created: [], skipped: [], rejected };
  let existing = [];
  try {
    existing = JSON.parse(gh([
      'issue', 'list', '--repo', repo, '--state', 'all', '--limit', '1000',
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
  const commit = arg('--commit');
  const resultFile = arg('--result');
  const diffFile = arg('--diff');
  if (!repo || !pr || !resultFile) {
    throw new Error('usage: review-result.mjs --repo <owner/repo> --pr <number> --result <file> [--diff <file>] [--commit <sha>]');
  }
  const rawText = readFileSync(resultFile, 'utf8');
  const parsed = extractJson(rawText);
  if (!parsed) {
    console.log('::warning::reviewer output was not valid JSON; posting raw text (no inline comments or follow-ups)');
    const body = rawText.trim() || 'Review produced no output.';
    const payload = { body: body.slice(0, 60000), event: 'COMMENT' };
    if (commit) payload.commit_id = commit;
    gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify(payload));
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
    const rawLine = comment?.line;
    const line = Number(rawLine);
    const hasLine = rawLine !== undefined && rawLine !== null
      && String(rawLine).trim() !== '' && Number.isInteger(line);
    const severity = normalizeSeverity(comment?.severity);
    if (!path || !hasLine) {
      dropped.push(`- \`${path || '(no path)'}:${hasLine ? line : '?'}\` — [${severity}] ${body}`);
      continue;
    }
    if (diffValid) {
      const validLines = diffValid.get(path);
      if (!validLines || !validLines.has(line)) {
        dropped.push(`- \`${path}:${line}\` — [${severity}] ${body}`);
        continue;
      }
    }
    usableComments.push({ ...comment, line });
  }

  const droppedNotes = dropped.length > 0
    ? [`### Findings not on changed lines`, ...dropped]
    : [];
  if (dropped.length > 0) {
    console.log(`review-result: moved ${dropped.length} finding(s) to the summary (not on diff lines)`);
  }
  const initialSummary = [summary, ...droppedNotes].filter(Boolean).join('\n\n');
  // Post the review first so board state can never be created for commentary nobody can see.
  const posted = postReview(repo, pr, initialSummary, verdict, usableComments, commit);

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
      ...followUpResult.rejected.map((item) => `- ${item.title} (${item.reason})`),
    );
  }
  if (noteLines.length > 0) {
    const base = posted.body.length > 54000 ? `${posted.body.slice(0, 53900)}\n\n(truncated)` : posted.body;
    const finalBody = `${base}\n\n${noteLines.join('\n\n')}`;
    if (posted.reviewId) {
      try {
        updateReviewBody(repo, pr, posted.reviewId, finalBody);
      } catch (error) {
        console.log(`::warning::could not update the review body with follow-up notes: ${String(error.message).split('\n')[0]}`);
      }
    } else {
      console.log('::warning::could not update the review body with follow-up notes (missing review id)');
    }
  }

  console.log(`review-result: posted review (${verdict}), ${posted.inline} inline comment(s)`);
  console.log(`review-result: follow-ups created ${followUpResult.created.length}, skipped ${followUpResult.skipped.length}, rejected ${followUpResult.rejected.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(String(error?.message ?? error).split('\n')[0]);
    process.exit(1);
  }
}
