/**
 * Resolve the 40-character git commit sha stamped into a build.
 *
 * `BUILD_SHA` wins (used by deployments), then `GITHUB_SHA`, then the checked-out
 * `git rev-parse HEAD`; anything missing or malformed falls back to all zeroes so
 * local tarball builds still have a shaped value.
 */
import { execFileSync } from 'node:child_process';

export function readGitHead(): string | null {
  try {
    const value = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    return /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function resolveGitDir(): string | null {
  try {
    const dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim();
    return dir || null;
  } catch {
    return null;
  }
}

export function resolveBuildSha(
  env: NodeJS.ProcessEnv = process.env,
  gitHead: () => string | null = readGitHead,
): string {
  for (const key of ['BUILD_SHA', 'GITHUB_SHA']) {
    const value = env[key];
    if (value && /^[0-9a-f]{40}$/i.test(value.trim())) return value.trim().toLowerCase();
  }
  return gitHead() ?? '0'.repeat(40);
}
