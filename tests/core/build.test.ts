import { describe, expect, it } from 'vitest';

import { APP_SHA, APP_SHA_SHORT, shortSha } from '../../src/core/build.js';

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
});
