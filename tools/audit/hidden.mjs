#!/usr/bin/env node
/**
 * **Every element the game hides, measured in a real browser.**
 *
 * `tests/ui/hidden.test.ts` pins the stylesheet rule (`[hidden] { display: none !important }`),
 * but jsdom applies no external stylesheet, so no jsdom test can prove that a hidden element is
 * actually not painted. This probe does: it loads the *built* game in Chromium, at a desktop and
 * a touch-phone viewport, and reads `getComputedStyle(...).display` off every element the game
 * toggles through `hidden` / `setHidden`.
 *
 * Three passes, because they fail for different reasons:
 *
 * 1. **CSS pass** - no WebGL needed, exhaustive. Sweeps every `[hidden]` element, then walks a
 *    table of selector families and measures each element twice: with its `hidden` attribute
 *    removed (and every hidden ancestor revealed) it must have a real box, and with `hidden` set
 *    it must compute `display: none`. The ancestor reveal is the point: `getComputedStyle` returns
 *    `none` for a child of a `display: none` ancestor, so without it every assertion passes
 *    vacuously. The title screen is also asserted here: the play HUD layer must not be painted
 *    outside a run, because every menu backdrop is translucent and would composite it through.
 * 2. **App-path pass** - real clicks through the menus, re-running the sweep in each state.
 * 3. **In-play pass** - only when WebGL2 exists. Starts a real run, checks the HUD, drives the
 *    prompt through `GameHud.update`, and pauses.
 *
 * Deliberately **not** part of `npm run ci`: it needs a Chromium binary and a built `dist/`.
 *
 *     npm run build:only
 *     npm run audit:hidden
 *
 * Overrides: `CHROMIUM_PATH` (default `/usr/bin/chromium`) and `BASE_URL` (default: spawn
 * `vite preview` on 127.0.0.1:4173 and shut it down afterwards).
 *
 * The result is a claim about the current build, not about the source: run it after `build:only`.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_INDEX = resolve(ROOT, 'dist', 'index.html');
const CHROMIUM_PATH = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const PORT = 4173;
const BASE_URL = `${(process.env.BASE_URL ?? `http://127.0.0.1:${PORT}`).replace(/\/+$/, '')}/`;
const PAGE_ORIGIN = new URL(BASE_URL).origin;

/** The account the logged-in pass pretends the server returned. */
const FAKE_ACCOUNT = {
  uid: '1',
  uidFormatted: '000000001',
  login: 'probe',
  username: 'Probe',
};

/**
 * The hideable families, and how many elements each must match.
 *
 * The counts are asserted so a selector that stops matching fails loudly instead of passing
 * vacuously. The touch layer is built only on a coarse pointer, so those two families are absent
 * on desktop by design and present once on mobile.
 */
const FAMILIES = [
  { selector: '.screen', expected: 10 },
  { selector: '.account .account__view', expected: 4 },
  { selector: '.account__editor', expected: 1 },
  { selector: '.account__error', expected: 4 },
  { selector: '.settings__warn', expected: 1 },
  { selector: '.notice', expected: 2 },
  // Eight entries in the title menu, eleven in the pause menu and two on the results screen: the
  // menus own separate button sets (a DOM node has one parent), and all twenty-one are hideable
  // by auth state or by which screen is up.
  { selector: '.menu .btn', expected: 21 },
  // The play HUD layer: an existence/count guard as much as a hideable. It declares no `display`
  // of its own, so the user-agent `[hidden]` rule is enough for it - the families that set a
  // `display` are what exercise the global `!important` rule. Its *state* is asserted separately:
  // `none` at the title, in every menu and while paused, and a display other than `none` in play.
  { selector: '.hud-layer', expected: 1 },
  { selector: '.crosshair', expected: 1 },
  { selector: '.damage-flash', expected: 1 },
  { selector: '.death', expected: 1 },
  { selector: '.prompt', expected: 1 },
  { selector: '.touch', expected: { desktop: 0, mobile: 1 } },
  { selector: '.touch__floors', expected: { desktop: 0, mobile: 1 } },
];

const VIEWPORTS = [
  { name: 'desktop', options: { viewport: { width: 1280, height: 720 } } },
  {
    name: 'mobile',
    // Landscape phone. `hasTouch` gives `navigator.maxTouchPoints > 0`, which is `isCoarsePointer`'s
    // fallback when `(pointer: coarse)` is not matched - the same signal the real game uses.
    options: { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  },
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ------------------------------------------------------------------ serving

function startPreview() {
  const state = { child: null, output: '', exit: null };
  const child = spawn(
    'npx',
    ['--no-install', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  state.child = child;
  child.stdout.on('data', (chunk) => {
    state.output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    state.output += chunk;
  });
  child.on('exit', (code, signal) => {
    state.exit = { code, signal };
  });
  return state;
}

async function waitForServer(state, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    if (state.exit !== null) {
      throw new Error(`vite preview exited (${JSON.stringify(state.exit)}):\n${state.output.trim()}`);
    }
    try {
      const response = await fetch(BASE_URL, { method: 'GET' });
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = String(error?.cause?.code ?? error?.message ?? error);
    }
    await delay(150);
  }
  throw new Error(`vite preview did not answer on ${BASE_URL} within ${timeoutMs}ms (${last})`);
}

// ------------------------------------------------------------------ browser

async function launch(args) {
  return chromium.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    chromiumSandbox: false,
    args,
  });
}

/** Whether WebGL2 can be created in this browser, and which renderer answers. */
async function detectWebGl2(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('about:blank');
  const result = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return { webgl2: false, renderer: null };
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      webgl2: true,
      renderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  });
  await context.close();
  return result;
}

function captureErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const url = message.location()?.url ?? '';
    // The probe aborts every `/api/**` request on purpose (an un-intercepted fetch would go to
    // the production API), and the browser logs that as a console error. Expected, not a finding.
    if (
      /\/api\//.test(text) ||
      /\/api\//.test(url) ||
      /178-128-198-125\.sslip\.io/.test(text) ||
      /178-128-198-125\.sslip\.io/.test(url)
    ) {
      return;
    }
    errors.push(`console: ${text}`);
  });
  return errors;
}

function reportCapturedErrors(label, errors) {
  if (errors.length === 0) return;
  console.log(`\n  captured ${label} page errors (${errors.length}):`);
  for (const error of errors) console.log(`    ${error}`);
}

async function boot(page, errors) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  try {
    await page.waitForSelector('.screen--start:not([hidden])', { timeout: 60_000 });
    // The global is published only after the city and the assets are built, so waiting for it
    // means the shell is fully assembled and `accounts.restore()` has settled.
    await page.waitForFunction(() => Boolean(globalThis.cyberparkour?.game), null, { timeout: 60_000 });
  } catch (error) {
    throw new Error(
      `the game did not boot: ${error.message}` +
        (errors.length > 0 ? `\n  page errors:\n    ${errors.join('\n    ')}` : ''),
    );
  }
}

// ------------------------------------------------------------------ page probes

async function visibleScreens(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.screen')]
      .filter((element) => getComputedStyle(element).display !== 'none')
      .map((element) => ({ className: element.className, display: getComputedStyle(element).display })),
  );
}

async function screenDisplay(page, modifier) {
  return page.evaluate((name) => {
    const element = [...document.querySelectorAll('.screen')].find((node) => node.classList.contains(name));
    return element ? getComputedStyle(element).display : 'absent';
  }, modifier);
}

/** The play HUD layer's computed display, or 'absent' if the game has not built it. */
async function hudLayerDisplay(page) {
  return page.evaluate(() => {
    const element = document.querySelector('.hud-layer');
    return element ? getComputedStyle(element).display : 'absent';
  });
}

async function sweepHidden(page, label, { failFast = true } = {}) {
  const sweep = await page.evaluate(() => {
    const describe = (element) => {
      const classes =
        typeof element.className === 'string' && element.className.trim().length > 0
          ? `.${element.className.trim().split(/\s+/).join('.')}`
          : '';
      return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes}`;
    };
    const hidden = [...document.querySelectorAll('[hidden]')];
    return {
      count: hidden.length,
      bad: hidden
        .map((element) => ({ name: describe(element), display: getComputedStyle(element).display }))
        .filter((entry) => entry.display !== 'none'),
    };
  });
  if (sweep.bad.length > 0) {
    const rows = sweep.bad.map((entry) => `${entry.name} display:${entry.display}`).join(', ');
    const failure = `[hidden] sweep after "${label}": ${rows}`;
    if (failFast) throw new Error(failure);
    console.log(`  FAIL ${failure}`);
    return { ...sweep, failure };
  }
  console.log(`  [hidden] sweep after "${label}": ${sweep.count} element(s), all display:none`);
  return sweep;
}

async function clickButton(page, label) {
  const scope = page.locator('.screen:not([hidden])');
  const count = await scope.count();
  assert(count === 1, `expected exactly one visible .screen, found ${count}`);
  const buttons = scope
    .locator('button:visible')
    .filter({ hasText: new RegExp(`^${escapeRegExp(label)}$`) });
  const matches = await buttons.count();
  assert(matches === 1, `expected exactly one visible "${label}" button in the visible screen, found ${matches}`);
  await buttons.first().click();
}

async function waitForScreen(page, expectedClass) {
  await page.waitForFunction(
    (cls) => {
      const visible = [...document.querySelectorAll('.screen')].filter(
        (element) => getComputedStyle(element).display !== 'none',
      );
      return visible.length === 1 && visible[0].classList.contains(cls);
    },
    expectedClass,
    { timeout: 15_000 },
  );
}

function modifierOf(className) {
  const modifier = className.split(/\s+/).find((name) => name.startsWith('screen--'));
  assert(modifier !== undefined, `no screen-- modifier in "${className}"`);
  return modifier;
}

async function navigate(page, label, expectedClass) {
  const before = await visibleScreens(page);
  assert(before.length === 1, `before "${label}" expected one visible .screen, found ${before.length}`);
  const previous = modifierOf(before[0].className);

  await clickButton(page, label);
  await waitForScreen(page, expectedClass);

  const after = await visibleScreens(page);
  assert(after.length === 1, `after "${label}" expected one visible .screen, found ${after.length}`);
  assert(
    after[0].className.split(/\s+/).includes(expectedClass),
    `after "${label}" expected ${expectedClass}, visible screen is "${after[0].className}"`,
  );

  const previousDisplay = await screenDisplay(page, previous);
  assert(
    previousDisplay === 'none',
    `${previous} should be display:none after navigating away, computed "${previousDisplay}"`,
  );

  // **Play chrome does not survive into a menu.** Every menu backdrop is a radial gradient with
  // alpha 0.72-0.94, so a play HUD left up is not "behind the screen" - it composites through it.
  const hudDisplay = await hudLayerDisplay(page);
  assert(
    hudDisplay === 'none',
    `.hud-layer should be display:none while ${expectedClass} is up, computed "${hudDisplay}"`,
  );

  await sweepHidden(page, `${label} -> ${expectedClass}`);
  console.log(`  ${label.padEnd(10)} -> ${expectedClass.padEnd(18)} previous ${previous} display:none`);
}

async function accountViews(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.account .account__view')]
      .filter((element) => getComputedStyle(element).display !== 'none')
      .map((element) => ({
        hidden: element.hasAttribute('hidden'),
        display: getComputedStyle(element).display,
        heading: element.querySelector('.screen__heading')?.textContent ?? '',
      })),
  );
}

async function assertAccountView(page, heading) {
  const views = await accountViews(page);
  assert(views.length === 1, `expected exactly one visible account view, found ${views.length}`);
  assert(views[0].hidden === false, `the visible account view still carries the hidden attribute`);
  assert(views[0].display !== 'none', `the visible account view computes display:${views[0].display}`);
  assert(
    views[0].heading.trim() === heading,
    `expected the ${heading} view, the visible one is "${views[0].heading}"`,
  );
}

// ------------------------------------------------------------------ pass A: CSS

async function cssPass(page, viewportName) {
  // Collected rather than thrown one at a time: the point of this pass is the full list, and the
  // revert experiment (`!important` removed from the global rule) has to report every family that
  // then fails, not stop at the first element.
  const failures = [];
  const titleSweep = await sweepHidden(page, 'title', { failFast: false });
  if (titleSweep.failure !== undefined) failures.push(titleSweep.failure);

  // **The play HUD is not painted outside a run.** It is built once at boot and only shown by the
  // game's status, so at the title it must be the `hidden` attribute, `display: none`, and a zero
  // box - the box is the pixel-level proof, because "not painted" is what a zero box means even if
  // a later override got the computed display right for the wrong reason. This used to be a note
  // that recorded the opposite (a full health bar, an empty hint pill and a pulsing CALLING…
  // banner under the title's 0.72-alpha backdrop), and a note is not a test.
  const hudAtTitle = await page.evaluate(() => {
    const element = document.querySelector('.hud-layer');
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      hidden: element.hasAttribute('hidden'),
      display: getComputedStyle(element).display,
      box: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
    };
  });
  if (hudAtTitle === null) {
    failures.push('at the title .hud-layer is missing from the document, so the play HUD cannot be measured');
  } else {
    console.log(`  title .hud-layer hidden:${hudAtTitle.hidden} display:${hudAtTitle.display} box:${hudAtTitle.box}`);
    if (!hudAtTitle.hidden) {
      failures.push(
        'at the title .hud-layer does not carry the hidden attribute: the play HUD is being composited under the title screen',
      );
    }
    if (hudAtTitle.display !== 'none') {
      failures.push(
        `at the title .hud-layer computes display:"${hudAtTitle.display}", expected "none": the play HUD is being composited under the title screen`,
      );
    }
    if (hudAtTitle.box !== '0x0') {
      failures.push(
        `at the title .hud-layer has a ${hudAtTitle.box} box: the play HUD is being composited under the title screen`,
      );
    }
  }

  const result = await page.evaluate(
    ({ families, viewport }) => {
      const describe = (element) => {
        const classes =
          typeof element.className === 'string' && element.className.trim().length > 0
            ? `.${element.className.trim().split(/\s+/).join('.')}`
            : '';
        return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes}`;
      };
      const signature = () =>
        [...document.querySelectorAll('[hidden]')].map(describe).sort().join('|');

      const before = signature();
      const measured = families.map((family) => {
        const expected =
          typeof family.expected === 'number' ? family.expected : family.expected[viewport];
        const nodes = [...document.querySelectorAll(family.selector)];
        const rows = nodes.map((element, index) => {
          // Every hidden ancestor between the element and <body> is revealed for the "shown"
          // measurement. Without this, a child of a hidden screen computes `none` in both states
          // and the assertion proves nothing.
          const ancestors = [];
          for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
            if (node.hasAttribute('hidden')) ancestors.push(node);
          }
          const selfHidden = element.hasAttribute('hidden');

          for (const ancestor of ancestors) ancestor.removeAttribute('hidden');
          element.removeAttribute('hidden');
          const shown = getComputedStyle(element).display;

          element.setAttribute('hidden', '');
          const hidden = getComputedStyle(element).display;

          // Restore exactly what was there: the element's own state, and every ancestor's.
          if (selfHidden) element.setAttribute('hidden', '');
          else element.removeAttribute('hidden');
          for (const ancestor of ancestors) ancestor.setAttribute('hidden', '');

          return { index, name: describe(element), shown, hidden, selfHidden };
        });
        return { selector: family.selector, expected, count: nodes.length, rows };
      });
      return { measured, before, after: signature() };
    },
    { families: FAMILIES, viewport: viewportName },
  );

  console.log('  family                          count  shown        hidden');
  for (const family of result.measured) {
    const shown = [...new Set(family.rows.map((row) => row.shown))].join('/') || '-';
    const hidden = [...new Set(family.rows.map((row) => row.hidden))].join('/') || '-';
    const countOk = family.count === family.expected;
    console.log(
      `  ${family.selector.padEnd(30)} ${String(family.count).padStart(5)}  ${shown.padEnd(12)} ${hidden}`,
    );
    if (!countOk) {
      failures.push(
        `${family.selector}: matched ${family.count} element(s), expected ${family.expected}`,
      );
    }
    for (const row of family.rows) {
      if (row.shown === 'none') {
        failures.push(
          `${family.selector}[${row.index}] ${row.name}: shown display "none" (an ancestor is still hidden)`,
        );
      }
      if (row.hidden !== 'none') {
        failures.push(
          `${family.selector}[${row.index}] ${row.name}: hidden display "${row.hidden}", expected "none" (shown was "${row.shown}")`,
        );
      }
    }
  }

  assert(
    result.before === result.after,
    'the family pass did not restore the hidden attributes exactly (the [hidden] set changed)',
  );

  // The deliberate fade idioms: class-driven hiding that is *not* the hidden attribute. These are
  // recorded because "hidden" has three implementations in this stylesheet, and only one of them
  // is the attribute.
  const idioms = await page.evaluate(async () => {
    const read = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return { display: style.display, opacity: style.opacity };
    };
    const target = [
      { selector: '.trial', className: 'trial--off' },
      { selector: '.call', className: 'call--off' },
      { selector: '.hint', className: 'hint--off' },
      { selector: '.hud', className: 'hud--hidden' },
    ];
    // **The play HUD layer is revealed for this measurement, and put back exactly as it was.**
    // Three of these four idioms live inside `.hud-layer`, which since #58 carries `hidden` outside
    // a run - and a child of a `display: none` ancestor computes `none` whatever its own class says,
    // so measuring them under it would assert nothing. The restore is exact because this block may
    // only change the state it added.
    const layer = document.querySelector('.hud-layer');
    const layerHidden = layer !== null && layer.hasAttribute('hidden');
    layer?.removeAttribute('hidden');
    const added = [];
    for (const entry of target) {
      const element = document.querySelector(entry.selector);
      if (!element) continue;
      if (!element.classList.contains(entry.className)) {
        element.classList.add(entry.className);
        added.push(entry);
      }
    }
    // The longest fade here is 120 ms; 260 ms leaves the measured opacity settled rather than
    // mid-transition.
    await new Promise((resolve) => setTimeout(resolve, 260));
    const measured = Object.fromEntries(target.map((entry) => [entry.selector, read(entry.selector)]));
    for (const entry of added) document.querySelector(entry.selector)?.classList.remove(entry.className);
    if (layer !== null) {
      if (layerHidden) layer.setAttribute('hidden', '');
      else layer.removeAttribute('hidden');
    }
    return measured;
  });

  const idiomRows = [
    ['.trial--off', idioms['.trial'], 'none', null],
    ['.call--off', idioms['.call'], 'none', null],
    ['.hint--off', idioms['.hint'], 'flex', 0],
    ['.hud--hidden', idioms['.hud'], 'block', 0],
  ];
  for (const [name, value, display, opacity] of idiomRows) {
    assert(value !== null, `${name}: the element is missing`);
    if (value.display !== display) {
      failures.push(`${name}: display "${value.display}", expected "${display}"`);
    }
    if (opacity !== null && Number(value.opacity) !== opacity) {
      failures.push(`${name}: opacity "${value.opacity}", expected "${opacity}"`);
    }
    console.log(
      `  class idiom ${name.padEnd(14)} display:${value.display.padEnd(6)} opacity:${value.opacity}`,
    );
  }

  const finalSweep = await sweepHidden(page, 'CSS pass', { failFast: false });
  if (finalSweep.failure !== undefined) failures.push(finalSweep.failure);

  if (failures.length > 0) {
    console.log('\n  CSS pass failures:');
    for (const failure of failures) console.log(`    FAIL ${failure}`);
    throw new Error(`CSS pass failed with ${failures.length} finding(s); first: ${failures[0]}`);
  }
}

// ------------------------------------------------------------------ pass B: app path

async function appPath(page) {
  await navigate(page, 'Settings', 'screen--settings');
  await navigate(page, 'Back', 'screen--start');

  await navigate(page, 'Register', 'screen--account');
  await assertAccountView(page, 'REGISTER');
  console.log('  account view: exactly one view visible (REGISTER), display:grid');
  await navigate(page, 'Back', 'screen--start');

  await navigate(page, 'Log in', 'screen--account');
  await assertAccountView(page, 'LOG IN');
  console.log('  account view: exactly one view visible (LOG IN), display:grid');

  // The error line is a hideable of its own. Submitting the empty form is the real path that
  // shows it; its siblings must stay hidden.
  await clickButton(page, 'Log in');
  const error = await page.evaluate(() => {
    const view = [...document.querySelectorAll('.account .account__view')].find(
      (element) => getComputedStyle(element).display !== 'none',
    );
    const line = view?.querySelector('.account__error');
    return line
      ? { hidden: line.hasAttribute('hidden'), display: getComputedStyle(line).display, text: line.textContent }
      : null;
  });
  assert(error !== null, 'the login view has no .account__error line');
  assert(error.hidden === false, 'the empty-form error line still carries the hidden attribute');
  assert(error.display !== 'none', `the empty-form error line computes display:${error.display}`);
  console.log(`  account error: shown (display:${error.display}) "${error.text}"`);
  await sweepHidden(page, 'empty login form');
  await navigate(page, 'Back', 'screen--start');

  await navigate(page, 'About', 'screen--about');
  await navigate(page, 'Back', 'screen--start');

  await navigate(page, 'Controls', 'screen--menu');
  await navigate(page, 'Back', 'screen--start');
}

// ------------------------------------------------------------------ pass C: in play

async function inPlayPass(page, viewportName) {
  await clickButton(page, 'Play');

  // `status` is set to 'playing' synchronously, *before* the view exists; the renderer info is the
  // signal that the deferred build has actually produced a view.
  await page.waitForFunction(
    () => {
      const game = globalThis.cyberparkour?.game;
      return Boolean(game && game.rendererInfo !== null && game.currentStatus === 'playing');
    },
    null,
    { timeout: 90_000 },
  );
  // The loading screen comes down on the first rendered frame, which is after the view exists.
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.screen')].every(
        (element) => getComputedStyle(element).display === 'none',
      ),
    null,
    { timeout: 90_000 },
  );

  const playing = await page.evaluate(() => {
    const display = (selector) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).display : 'absent';
    };
    return {
      visibleScreens: [...document.querySelectorAll('.screen')].filter(
        (element) => getComputedStyle(element).display !== 'none',
      ).length,
      crosshair: display('.crosshair'),
      touch: display('.touch'),
      hudLayer: display('.hud-layer'),
    };
  });
  assert(playing.visibleScreens === 0, `expected zero visible .screen in play, found ${playing.visibleScreens}`);
  assert(playing.crosshair !== 'none', `.crosshair should be shown in play, display "${playing.crosshair}"`);
  assert(playing.hudLayer !== 'none', `.hud-layer should be shown in play, display "${playing.hudLayer}"`);
  if (viewportName === 'mobile') {
    assert(playing.touch !== 'none' && playing.touch !== 'absent', `.touch should be shown on a touch device, display "${playing.touch}"`);
  } else {
    assert(playing.touch === 'absent', `.touch should not exist on desktop, display "${playing.touch}"`);
  }
  console.log(
    `  in play: 0 visible .screen; .crosshair display:${playing.crosshair}; .touch display:${playing.touch}; .hud-layer display:${playing.hudLayer}`,
  );
  await sweepHidden(page, 'playing');

  // The prompt through its real writer. Done inside one evaluate so the frame loop cannot
  // overwrite the snapshot between the update and the measurement.
  const prompt = await page.evaluate(() => {
    const hud = globalThis.cyberparkour.game.options.gameHud;
    const element = document.querySelector('.prompt');
    const snapshot = {
      health: 100,
      maxHealth: 100,
      checkpoint: 0,
      checkpointCount: 5,
      elapsedSeconds: 0,
      running: false,
      collected: 0,
      collectibleCount: 10,
      goalArmed: false,
    };
    hud.update({ ...snapshot, prompt: { kind: 'call', title: 'CALL THE LIFT', detail: 'E' } });
    const shown = {
      hidden: element.hasAttribute('hidden'),
      display: getComputedStyle(element).display,
      title: element.querySelector('.prompt__title')?.textContent ?? '',
    };
    hud.update({ ...snapshot, prompt: null });
    const cleared = { hidden: element.hasAttribute('hidden'), display: getComputedStyle(element).display };
    return { shown, cleared };
  });
  assert(prompt.shown.hidden === false, 'the prompt still carries hidden after a prompt was set');
  assert(prompt.shown.display !== 'none', `the prompt computes display:${prompt.shown.display} when set`);
  assert(prompt.shown.title === 'CALL THE LIFT', `the prompt title is "${prompt.shown.title}"`);
  assert(prompt.cleared.hidden === true, 'the prompt is not hidden after prompt:null');
  assert(prompt.cleared.display === 'none', `the prompt computes display:${prompt.cleared.display} after prompt:null`);
  console.log(
    `  prompt: shown display:${prompt.shown.display} "${prompt.shown.title}"; cleared display:${prompt.cleared.display}`,
  );

  await page.evaluate(() => globalThis.cyberparkour.game.pause('probe'));
  await page.waitForFunction(
    () => {
      const visible = [...document.querySelectorAll('.screen')].filter(
        (element) => getComputedStyle(element).display !== 'none',
      );
      return visible.length === 1 && visible[0].classList.contains('screen--pause');
    },
    null,
    { timeout: 15_000 },
  );
  const paused = await page.evaluate(() => {
    const screen = document.querySelector('.screen--pause');
    const crosshair = document.querySelector('.crosshair');
    const hudLayer = document.querySelector('.hud-layer');
    return {
      display: getComputedStyle(screen).display,
      crosshair: crosshair ? getComputedStyle(crosshair).display : 'absent',
      hudLayer: hudLayer ? getComputedStyle(hudLayer).display : 'absent',
    };
  });
  assert(paused.display !== 'none', `.screen--pause computes display:${paused.display} after pause`);
  assert(paused.crosshair === 'none', `.crosshair should be hidden while paused, display "${paused.crosshair}"`);
  // A pause is a menu like any other: the play HUD goes with the crosshair, not under the
  // translucent pause backdrop showing the run's last health bar and clock.
  assert(
    paused.hudLayer === 'none',
    `.hud-layer should be hidden while paused, display "${paused.hudLayer}"`,
  );
  console.log(
    `  paused: .screen--pause display:${paused.display}; .crosshair display:${paused.crosshair}; .hud-layer display:${paused.hudLayer}`,
  );
  await sweepHidden(page, 'paused');
}

// ------------------------------------------------------------------ account panel, logged in

async function accountPass(page) {
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.screen--start .menu .btn')].some(
        (button) => button.textContent === 'My Account' && !button.hasAttribute('hidden'),
      ),
    null,
    { timeout: 30_000 },
  );

  await navigate(page, 'My Account', 'screen--account');
  await assertAccountView(page, 'MY ACCOUNT');

  const details = await page.evaluate(() => ({
    username: document.querySelector('.account__value:not(.account__value--uid)')?.textContent ?? '',
    uid: document.querySelector('.account__value--uid')?.textContent ?? '',
    editor: getComputedStyle(document.querySelector('.account__editor')).display,
  }));
  assert(details.username === FAKE_ACCOUNT.username, `username is "${details.username}"`);
  assert(details.uid === FAKE_ACCOUNT.uidFormatted, `UID is "${details.uid}"`);
  assert(details.editor === 'none', `.account__editor should start hidden, display "${details.editor}"`);
  console.log(`  account: username ${details.username}, UID ${details.uid}; editor display:none`);

  await clickButton(page, 'Edit');
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.account__editor')).display !== 'none',
    null,
    { timeout: 5_000 },
  );
  const editorShown = await page.evaluate(() => ({
    display: getComputedStyle(document.querySelector('.account__editor')).display,
    hidden: document.querySelector('.account__editor').hasAttribute('hidden'),
  }));
  assert(editorShown.hidden === false, 'the editor still carries hidden after Edit');
  console.log(`  editor: shown by Edit, display:${editorShown.display}`);

  await clickButton(page, 'Cancel');
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.account__editor')).display === 'none',
    null,
    { timeout: 5_000 },
  );
  console.log('  editor: hidden again by Cancel, display:none');
  await sweepHidden(page, 'editor closed');

  await clickButton(page, 'Log out');
  await assertAccountView(page, 'LOG OUT?');
  console.log('  logout prompt: exactly one view visible (LOG OUT?), display:grid');
  await clickButton(page, 'Cancel');
  await assertAccountView(page, 'MY ACCOUNT');
  console.log('  logout prompt: Cancel returns to MY ACCOUNT');

  await navigate(page, 'Back', 'screen--start');

  // The same four entries exist in both menus. The title-screen copy is enough to drive the
  // prompt once more from the other route; the family table already measured both sets.
  await clickButton(page, 'Log out');
  await assertAccountView(page, 'LOG OUT?');
  await clickButton(page, 'Cancel');
  await assertAccountView(page, 'MY ACCOUNT');
  await navigate(page, 'Back', 'screen--start');
  console.log('  title Log out -> LOG OUT? -> Cancel -> MY ACCOUNT -> Back -> title');
}

// ------------------------------------------------------------------ per viewport

async function auditViewport(browser, viewport, webgl) {
  console.log(`\n== ${viewport.name} ${viewport.options.viewport.width}x${viewport.options.viewport.height} ==`);

  const baseline = await browser.newContext(viewport.options);
  const loggedIn = await browser.newContext(viewport.options);
  let errors = [];
  let accountErrors = [];
  try {
    // An un-intercepted fetch would reach the production API and can hang for 15 s. Abort
    // everything for the logged-out baseline.
    await baseline.route('**/api/**', (route) => route.abort());
    // The logged-in pass answers `/api/account/me` as the server would, CORS included.
    await loggedIn.route('**/api/**', (route) => {
      const request = route.request();
      if (request.url().endsWith('/api/account/me')) {
        return route.fulfill({
          status: 200,
          headers: {
            'content-type': 'application/json',
            'access-control-allow-origin': PAGE_ORIGIN,
            'access-control-allow-credentials': 'true',
          },
          body: JSON.stringify({ account: FAKE_ACCOUNT }),
        });
      }
      return route.abort();
    });

    const page = await baseline.newPage();
    errors = captureErrors(page);
    await boot(page, errors);

    console.log('\nCSS pass');
    await cssPass(page, viewport.name);

    console.log('\nApp path');
    await appPath(page);

    if (webgl.webgl2) {
      console.log('\nIn-play pass');
      await inPlayPass(page, viewport.name);
    } else {
      console.log('\nIn-play pass: SKIP (no WebGL2)');
    }

    console.log('\nAccount panel (logged in)');
    const accountPage = await loggedIn.newPage();
    accountErrors = captureErrors(accountPage);
    await boot(accountPage, accountErrors);
    await accountPass(accountPage);

    console.log(
      `\nRESULT ${viewport.name}: PASS (in-play ${webgl.webgl2 ? 'measured' : 'skipped: no WebGL2'})`,
    );
  } finally {
    // Always printed, including on a failure: a `GraphicsUnavailableError` thrown while starting
    // play must be visible rather than swallowed by a timeout message.
    reportCapturedErrors('baseline', errors);
    reportCapturedErrors('logged-in', accountErrors);
    await baseline.close();
    await loggedIn.close();
  }
}

// ------------------------------------------------------------------ main

let preview = null;
let browser = null;
try {
  if (!existsSync(CHROMIUM_PATH)) {
    throw new Error(
      `no Chromium at ${CHROMIUM_PATH}. Set CHROMIUM_PATH to a Chromium/Chrome binary; ` +
        'playwright-core ships no browser of its own.',
    );
  }
  if (process.env.BASE_URL === undefined && !existsSync(DIST_INDEX)) {
    throw new Error(`dist/index.html is missing - run \`npm run build:only\` first.`);
  }

  if (process.env.BASE_URL === undefined) {
    preview = startPreview();
    await waitForServer(preview);
  }

  // SwiftShader gives a headless Chromium a real WebGL2 context; the flag is what current
  // Chromium requires to allow it. If it is still absent, retry with the ANGLE selection.
  browser = await launch(['--enable-unsafe-swiftshader']);
  let webgl = await detectWebGl2(browser);
  if (!webgl.webgl2) {
    await browser.close();
    browser = await launch(['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader']);
    webgl = await detectWebGl2(browser);
  }
  console.log(
    `WebGL2: ${webgl.webgl2 ? 'available' : 'absent'}` +
      (webgl.renderer ? ` (${webgl.renderer})` : ''),
  );
  console.log(`Chromium: ${CHROMIUM_PATH}`);
  console.log(`Serving: ${BASE_URL}`);

  const viewportFailures = [];
  for (const viewport of VIEWPORTS) {
    try {
      await auditViewport(browser, viewport, webgl);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nRESULT ${viewport.name}: FAIL - ${message}`);
      viewportFailures.push(`${viewport.name}: ${message}`);
    }
  }

  if (viewportFailures.length > 0) {
    throw new Error(`${viewportFailures.length} viewport(s) failed`);
  }
  // The in-play half is part of the result, so the summary says which half ran: a green line that
  // did not mention a skipped pass would read as a complete audit.
  console.log(
    `\nAll viewports passed${webgl.webgl2 ? '' : ' (in-play skipped: no WebGL2)'}.`,
  );
} catch (error) {
  console.error(`\nAUDIT FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (browser !== null) await browser.close().catch(() => {});
  if (preview !== null && preview.child !== null) {
    preview.child.kill('SIGTERM');
    await delay(150);
  }
}
