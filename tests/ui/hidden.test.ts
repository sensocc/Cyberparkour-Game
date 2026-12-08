/**
 * **`[hidden]` must always mean "do not render".**
 *
 * This is the only test in the suite that reads `style.css`, and it exists because jsdom cannot
 * check the thing that actually broke. Measured with a probe: jsdom computes
 * `display: grid` for an element that is both `.account__editor` and `[hidden]` - it applies no
 * external stylesheet at all, so a DOM-only test reports "hidden" while the browser paints it.
 *
 * The cascade rule at fault is not about specificity. The browser's built-in
 * `[hidden] { display: none }` is a *user-agent* rule, and the author origin outranks the UA
 * origin whatever the selectors look like - so the moment a panel says `display: grid`, its
 * `hidden` attribute stops working. That bit the account views in V2.5.3 (four screens stacked in
 * one scroller) and the username editor in V2.5.5 (field and buttons visible before Edit). One
 * global `!important` rule fixes the class of bug; this test is what keeps the rule in place.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const STYLE_PATH = fileURLToPath(new URL('../../src/style.css', import.meta.url));
const css = readFileSync(STYLE_PATH, 'utf8');

describe('the stylesheet', () => {
  it('makes [hidden] win over any author display', () => {
    // A bare `[hidden]` selector at the start of a line - not `.screen[hidden]` or any other
    // scoped variant, which only covers one element - carrying `!important`.
    expect(
      css,
      'a global `[hidden] { display: none !important }` rule is missing; without it every panel ' +
        'that sets its own `display` ignores the hidden attribute',
    ).toMatch(/^\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/m);
  });

  it('does not weaken that rule to a per-selector patch', () => {
    // The V2.5.3 fix was `.account .account__view[hidden] { display: none }` - correct for those
    // four views and useless for the next panel, which is exactly how V2.5.5 happened. The global
    // rule must be the one doing the work, so there must be no *scoped* `display: none` rule that
    // the global one is merely duplicating.
    const scopedHiddenRules = [...css.matchAll(/^[^\n{]*\[hidden\][^\n{]*\{[^}]*display:\s*none/gm)]
      .map((match) => (match[0].split('{')[0] ?? '').trim())
      .filter((selector) => selector !== '[hidden]');
    // Some remain and are harmless - they predate the global rule and express layout intent
    // beside their element. What must not exist is one that relies on `!important` instead,
    // because two sources of truth for "hidden" is how the next one gets missed.
    for (const selector of scopedHiddenRules) {
      expect(css, `${selector} should not need !important`).not.toMatch(
        new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^}]*!important`, 'm'),
      );
    }
  });
});
