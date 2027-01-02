#!/usr/bin/env node
/**
 * Posts the official GitHub Copilot Code Review plugin's report to a pull request.
 *
 * The plugin (github/copilot-code-review-plugin-dist) returns a `<review_findings>`
 * element containing JSON with a `findings` array. This script anchors those findings
 * as inline review comments on changed diff lines (or lists them in the review body if
 * they cannot be anchored) and posts an advisory COMMENT review. The review content is
 * the official plugin's; this script only delivers it to GitHub.
 *
 * Usage:
 *   node tools/agent/copilot-review-result.mjs --repo <owner/repo> --pr <number> \
 *     --result <file> [--diff <file>] [--commit <sha>]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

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

/** Extracts the findings object from the official plugin's `<review_findings>` wrapper. */
export function extractReviewFindings(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const candidates = [];
  // The report can mention `<review_findings>` in its own prose before the real block, so start
  // at every opening tag and try the text up to the next closing tag; keep the first parseable
  // findings object.
  const openTag = '<review_findings>';
  const closeTag = '</review_findings>';
  let from = 0;
  while (from < trimmed.length) {
    const start = trimmed.indexOf(openTag, from);
    if (start < 0) break;
    const end = trimmed.indexOf(closeTag, start + openTag.length);
    if (end < 0) break;
    candidates.push(trimmed.slice(start + openTag.length, end).trim());
    from = start + openTag.length;
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) candidates.push(trimmed);
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1].trim());
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.findings)) return parsed;
    } catch {
      // Try the next shape.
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

function normalizeSeverity(value) {
  const normalized = String(value ?? 'moderate').trim().toLowerCase();
  return ['critical', 'moderate', 'nit'].includes(normalized) ? normalized : 'moderate';
}

export function formatFindingBody(finding, includeSuggestion = true) {
  const content = String(finding?.comment_content ?? finding?.body ?? '').trim();
  if (!content) return '';
  const severity = normalizeSeverity(finding?.severity);
  const type = String(finding?.comment_type ?? '').trim();
  let body = type ? `**${severity} · ${type}** — ${content}` : `**${severity}** — ${content}`;
  if (includeSuggestion && typeof finding?.suggested_fix === 'string') {
    const longestTicks = Math.max(0, ...[...finding.suggested_fix.matchAll(/`+/g)].map((match) => match[0].length));
    const fence = '`'.repeat(Math.max(3, longestTicks + 1));
    body += `\n\n${fence}suggestion\n${finding.suggested_fix}\n${fence}`;
  } else if (!includeSuggestion && typeof finding?.suggested_fix === 'string') {
    body += `\n\n_Suggested fix omitted: its line range is not in this diff._`;
  } else if (finding?.fix_skip_reason) {
    body += `\n\n_No automatic fix: ${String(finding.fix_skip_reason)}._`;
  }
  return body;
}

function parseReviewId(response) {
  try {
    const parsed = JSON.parse(response);
    return typeof parsed?.id === 'number' ? parsed.id : null;
  } catch {
    return null;
  }
}

function postReview(repo, pr, summary, comments, commit) {
  const inline = comments.map((comment) => {
    const payload = {
      path: String(comment.path).trim(),
      line: Number(comment.line),
      side: 'RIGHT',
      body: comment.body,
    };
    if (comment.startLine) {
      payload.start_line = Number(comment.startLine);
      payload.start_side = 'RIGHT';
    }
    return payload;
  });
  let body = `## Copilot Code Review\n\n${summary}`;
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
    console.log(`::warning::inline review rejected; falling back to summary: ${String(error.message).split('\n')[0]}`);
    const listed = inline.map((comment) => `- \`${comment.path}:${comment.line}\` ${comment.body}`);
    const fallback = `${body}\n\n### Inline comments (posted in body because GitHub rejected the anchors)\n\n${listed.join('\n')}`.slice(0, 60000);
    const response = gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify({ ...base, body: fallback }));
    return { inline: 0, reviewId: parseReviewId(response), body: fallback };
  }
}

function main() {
  const repo = arg('--repo');
  const pr = arg('--pr');
  const commit = arg('--commit');
  const resultFile = arg('--result');
  const diffFile = arg('--diff');
  if (!repo || !pr || !resultFile) {
    throw new Error('usage: copilot-review-result.mjs --repo <owner/repo> --pr <number> --result <file> [--diff <file>] [--commit <sha>]');
  }
  const rawText = readFileSync(resultFile, 'utf8');
  const parsed = extractReviewFindings(rawText);
  if (!parsed) {
    console.log('::warning::plugin output was not a review_findings JSON object; posting raw text (no inline comments)');
    const payload = { body: (rawText.trim() || 'Copilot Code Review produced no output.').slice(0, 60000), event: 'COMMENT' };
    if (commit) payload.commit_id = commit;
    gh(['api', `repos/${repo}/pulls/${pr}/reviews`, '--method', 'POST', '--input', '-'],
      JSON.stringify(payload));
    console.log('copilot-review-result: result was not structured; posted raw text as review summary');
    return;
  }

  const diffValid = diffFile ? parseDiffLines(readFileSync(diffFile, 'utf8')) : null;
  const usableComments = [];
  const dropped = [];
  for (const finding of parsed.findings) {
    const path = String(finding?.file_location ?? '').trim();
    const rawLine = finding?.end_line ?? finding?.start_line ?? finding?.line;
    const line = Number(rawLine);
    const hasLine = rawLine !== undefined && rawLine !== null
      && String(rawLine).trim() !== '' && Number.isInteger(line);
    const rawStart = finding?.start_line;
    const findingStart = rawStart !== undefined && rawStart !== null && Number.isInteger(Number(rawStart))
      && Number(rawStart) !== line ? Number(rawStart) : null;

    // A suggestion block replaces the comment's selected lines. If the plugin supplied
    // fix_start_line/fix_end_line, anchor the comment (and its suggestion) to that range.
    const fixStartRaw = finding?.fix_start_line;
    const fixEndRaw = finding?.fix_end_line;
    const fixStart = Number(fixStartRaw);
    const fixEnd = Number(fixEndRaw);
    const hasFixRange = fixStartRaw !== undefined && fixStartRaw !== null
      && fixEndRaw !== undefined && fixEndRaw !== null
      && Number.isInteger(fixStart) && Number.isInteger(fixEnd)
      && fixStart >= 1 && fixEnd >= fixStart;
    let commentLine = hasFixRange ? fixEnd : line;
    let commentStart = hasFixRange
      ? (fixStart !== fixEnd ? fixStart : null)
      : findingStart;
    let includeSuggestion = true;
    if (hasFixRange && diffValid) {
      const validLines = diffValid.get(path);
      // GitHub rejects a multiline comment whose range crosses a gap in the diff, so verify
      // every line of the fix range is present, not just the two endpoints.
      const covered = validLines
        ? [...validLines].filter((number) => number >= fixStart && number <= fixEnd).length
        : 0;
      if (!validLines || covered !== fixEnd - fixStart + 1) {
        // Cannot safely anchor the fix range; keep the finding on its own lines without the block.
        includeSuggestion = false;
        commentLine = line;
        commentStart = findingStart;
      }
    }
    const body = formatFindingBody(finding, includeSuggestion);
    if (!body) continue;
    if (!path || !hasLine) {
      dropped.push(`- \`${path || '(no path)'}:${hasLine ? line : '?'}\` ${body}`);
      continue;
    }
    if (diffValid) {
      const validLines = diffValid.get(path);
      if (
        !validLines
        || !validLines.has(commentLine)
        || (commentStart !== null && !validLines.has(commentStart))
      ) {
        dropped.push(`- \`${path}:${line}\` ${formatFindingBody(finding, false)}`);
        continue;
      }
    }
    usableComments.push({ path, line: commentLine, startLine: commentStart, body });
  }

  const reviewed = parsed.reviewed_changes && typeof parsed.reviewed_changes === 'object'
    ? Object.keys(parsed.reviewed_changes).length
    : 0;
  const droppedNotes = dropped.length > 0 ? [`### Findings not on changed lines`, ...dropped] : [];
  const summaryParts = [
    `Official GitHub Copilot Code Review plugin reported **${parsed.findings.length} finding(s)**` +
      (reviewed > 0 ? ` across ${reviewed} reviewed file(s).` : '.'),
    ...(parsed.incomplete !== undefined
      ? [`**Review incomplete:** ${typeof parsed.incomplete === 'string' ? parsed.incomplete : JSON.stringify(parsed.incomplete)}`]
      : []),
    ...droppedNotes,
  ];
  if (dropped.length > 0) {
    console.log(`copilot-review-result: moved ${dropped.length} finding(s) to the summary (not on diff lines)`);
  }
  const posted = postReview(repo, pr, summaryParts.join('\n\n'), usableComments, commit);
  console.log(`copilot-review-result: posted review, ${posted.inline} inline comment(s)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(String(error?.message ?? error).split('\n')[0]);
    process.exit(1);
  }
}
