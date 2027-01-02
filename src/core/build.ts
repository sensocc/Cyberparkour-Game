/**
 * Which source snapshot this build is running.
 *
 * The build injects the full 40-character git commit sha as `__BUILD_SHA__`
 * (see `vite.config.ts`). Nothing reads `package.json`'s version any more: the
 * rolling-release workflow is identified by the commit it was built from.
 *
 * The full sha is kept internally (crash reports, diagnostics, server `/health`)
 * so two snapshots can be compared exactly; UI surfaces display `shortSha`.
 */

declare const __BUILD_SHA__: string;

const candidate = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__.trim().toLowerCase() : '';
const sha = /^[0-9a-f]{40}$/.test(candidate) ? candidate : '0'.repeat(40);

/** The full 40-character hexadecimal commit sha stamped into this build. */
export const APP_SHA: string = sha;

/** The short 7-character form shown in the game UI. */
export const APP_SHA_SHORT: string = sha.slice(0, 7);

/** Shorten a full 40-character commit sha for display. */
export function shortSha(fullSha: string): string {
  return fullSha.slice(0, 7);
}
