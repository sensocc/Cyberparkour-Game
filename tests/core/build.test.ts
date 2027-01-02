import { describe, expect, it } from 'vitest';

import { APP_SHA, APP_SHA_SHORT, shortSha } from '../../src/core/build.js';
import { resolveBuildSha } from '../../tools/buildSha.ts';
import viteConfig from '../../vite.config.ts';

describe('build info', () => {
  it('exposes the full 40-character git sha and its 7-character UI form', () => {
    expect(APP_SHA).toMatch(/^[0-9a-f]{40}$/);
    expect(APP_SHA_SHORT).toBe(APP_SHA.slice(0, 7));
    expect(shortSha(APP_SHA)).toBe(APP_SHA_SHORT);
  });

  it('shortens a full sha for UI without changing the stored value', () => {
    const full = '0123456789abcdef0123456789abcdef01234567';
    expect(shortSha(full)).toBe('0123456');
    expect(full).toHaveLength(40);
  });

  it('uses the injected build sha rather than the all-zero fallback', () => {
    expect(APP_SHA).not.toBe('0'.repeat(40));
  });

  it('resolves BUILD_SHA, then GITHUB_SHA, then git HEAD, then zero fallback', () => {
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    const c = 'c'.repeat(40);
    expect(resolveBuildSha({ BUILD_SHA: a.toUpperCase(), GITHUB_SHA: b }, () => c)).toBe(a);
    expect(resolveBuildSha({ GITHUB_SHA: b }, () => c)).toBe(b);
    expect(resolveBuildSha({}, () => c)).toBe(c);
    expect(resolveBuildSha({}, () => null)).toBe('0'.repeat(40));
  });

  it('serves production assets relative to the deployed sub-path', () => {
    expect((viteConfig as { base?: string }).base).toBe('./');
  });
});
