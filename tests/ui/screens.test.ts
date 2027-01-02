// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';

import { button, el, setHidden } from '../../src/ui/dom.js';
import { buildCrashReport, emptyEnvironment, emptyGameState, type CrashReport } from '../../src/diagnostics/crashReport.js';
import { DEFAULT_SETTINGS, type GameSettings } from '../../src/core/settings.js';
import { GameUi, type UiCallbacks } from '../../src/ui/screens.js';

const FULL_SHA = '1234567890abcdef1234567890abcdef12345678';

function createReport(overrides: Partial<Parameters<typeof buildCrashReport>[0]> = {}): CrashReport {
  return buildCrashReport({
    error: new Error('simulated failure'),
    source: 'game-loop',
    severity: 'fatal',
    sha: FULL_SHA,
    environment: emptyEnvironment(),
    game: { ...emptyGameState(), levelId: 'demo-roof', frameCount: 120, elapsedSeconds: 3 },
    logs: ['0.000s INFO [app] booting'],
    now: () => new Date('2024-05-01T12:00:00.000Z'),
    idFactory: () => 'crash-test',
    ...overrides,
  });
}

interface Harness {
  readonly root: HTMLElement;
  readonly ui: GameUi;
  readonly calls: { [K in keyof UiCallbacks]: ReturnType<typeof vi.fn> };
  readonly lastReport: () => CrashReport | null;
}

function createUi(
  sha = FULL_SHA,
  levelName = 'Rooftop — Technical Demo',
  settings: GameSettings = DEFAULT_SETTINGS,
  touch = false,
): Harness {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  document.body.append(root);

  let captured: CrashReport | null = null;
  const calls = {
    onStart: vi.fn(),
    onResume: vi.fn(),
    onRestart: vi.fn(),
    onRespawn: vi.fn(),
    onMainMenu: vi.fn(),
    onQuit: vi.fn(),
    onDownloadReport: vi.fn((report: CrashReport) => {
      captured = report;
    }),
    onCopyReport: vi.fn((report: CrashReport) => {
      captured = report;
    }),
    onDownloadRecovered: vi.fn(),
    onSettingsChange: vi.fn(),
    onSettingsReset: vi.fn(),
    // **The real build always supplies these** (`main.ts` wires them to the account controller),
    // and `GameUi` hides every account button without them. A harness that omitted them would be
    // testing a configuration that cannot ship.
    onAccountLogin: vi.fn(),
    onAccountRegister: vi.fn(),
    onAccountLogout: vi.fn(),
    onAccountSetUsername: vi.fn(),
  };

  const ui = new GameUi({
    root,
    sha,
    levelName,
    settings,
    touch,
    callbacks: calls,
  });

  return { root, ui, calls, lastReport: () => captured };
}

function click(scope: HTMLElement, label: RegExp): void {
  const target = [...scope.querySelectorAll('button')].find((entry) =>
    label.test(entry.textContent ?? ''),
  );
  if (!target) throw new Error(`no button matching ${String(label)}`);
  target.click();
}

describe('GameUi construction', () => {
  it('renders all four screens', () => {
    const { root } = createUi();
    expect(root.querySelector('.screen--start')).not.toBeNull();
    expect(root.querySelector('.screen--pause')).not.toBeNull();
    expect(root.querySelector('.screen--ended')).not.toBeNull();
    expect(root.querySelector('.screen--crash')).not.toBeNull();
  });

  it('starts on the title screen with everything else hidden', () => {
    const { root } = createUi();
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--pause')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.screen--ended')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.screen--crash')?.hasAttribute('hidden')).toBe(true);
  });

  it('shows the shortened sha and level name', () => {
    const { root } = createUi(FULL_SHA);
    expect(root.querySelector('.title__sha')?.textContent).toBe('1234567 \u00b7 Rooftop \u2014 Technical Demo');
  });

  it('names the level later, once it has been built', () => {
    // The level is built after the shell (so a generator bug produces a crash report rather than
    // a blank page), so the title card learns the level's name after construction. Both title
    // lines - the start screen's and the About screen's - have to move together.
    const { root, ui } = createUi(FULL_SHA, '…');
    expect(root.querySelectorAll('.title__sha')[0]?.textContent).toContain('…');

    ui.setLevelName('Neon Grid');

    const labels = [...root.querySelectorAll('.title__sha')];
    expect(labels.length).toBeGreaterThan(1);
    for (const label of labels) {
      expect(label.textContent).toContain('1234567');
      expect(label.textContent).toContain('Neon Grid');
    }
  });

  it('lists the controls on their own screen', () => {
    const { root, ui } = createUi();
    ui.showControls();
    const text = root.querySelector('.screen--menu .controls')?.textContent ?? '';
    expect(text).toContain('W A S D');
    expect(text).toContain('Move');
    expect(text).toContain('Mouse');
    expect(text).toContain('Sprint');
    expect(text).toContain('F3');
    expect(text).toContain('Esc');
    expect(text).toContain('R');
  });

  it('hides the crosshair until the game is running', () => {
    const { root } = createUi();
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(true);
  });

  it('shows the touch look slider only on a touch device', () => {
    // A slider for a finger that does not exist on a desktop is noise, so the panel is built with
    // the device's answer and the row simply is not there for a mouse.
    const labels = (touch: boolean): string[] =>
      [...createUi(FULL_SHA, 'Rooftop', DEFAULT_SETTINGS, touch).root.querySelectorAll('.settings__label')].map(
        (node) => node.textContent ?? '',
      );

    expect(labels(false)).not.toContain('Touch look sensitivity');
    expect(labels(true)).toContain('Touch look sensitivity');
  });
});

describe('GameUi callbacks', () => {
  it('fires onStart from the title screen', () => {
    const { root, calls } = createUi();
    click(root.querySelector('.screen--start') as HTMLElement, /^play$/i);
    expect(calls.onStart).toHaveBeenCalledOnce();
  });

  it('offers a Respawn button in the pause menu', () => {
    const { root, ui, calls } = createUi();
    ui.showPause();
    click(root.querySelector('.screen--pause') as HTMLElement, /^respawn$/i);
    expect(calls.onRespawn).toHaveBeenCalledOnce();
  });

  it('fires onResume, onRespawn, onRestart and onQuit from the pause menu', () => {
    const { root, ui, calls } = createUi();
    ui.showPause();
    const pause = root.querySelector('.screen--pause') as HTMLElement;

    click(pause, /^resume$/i);
    click(pause, /^respawn$/i);
    click(pause, /^restart run$/i);
    click(pause, /quit/i);

    expect(calls.onResume).toHaveBeenCalledOnce();
    expect(calls.onRespawn).toHaveBeenCalledOnce();
    expect(calls.onRestart).toHaveBeenCalledOnce();
    expect(calls.onQuit).toHaveBeenCalledOnce();
  });

  it('fires onRestart from the ended screen', () => {
    const { root, ui, calls } = createUi();
    ui.showEnded();
    click(root.querySelector('.screen--ended') as HTMLElement, /start a new session/i);
    expect(calls.onRestart).toHaveBeenCalledOnce();
  });

  it('passes the report to the download and copy handlers', () => {
    const { root, ui, calls, lastReport } = createUi();
    const report = createReport();
    ui.showCrash(report);
    const crash = root.querySelector('.screen--crash') as HTMLElement;

    click(crash, /download report/i);
    expect(calls.onDownloadReport).toHaveBeenCalledWith(report);
    expect(lastReport()).toBe(report);

    click(crash, /copy report/i);
    expect(calls.onCopyReport).toHaveBeenCalledWith(report);
  });

  it('ignores export clicks when no report is loaded', () => {
    const { root, calls } = createUi();
    const crash = root.querySelector('.screen--crash') as HTMLElement;

    // The crash screen exists from the start but holds no report yet.
    click(crash, /download report/i);
    click(crash, /copy report/i);

    expect(calls.onDownloadReport).not.toHaveBeenCalled();
    expect(calls.onCopyReport).not.toHaveBeenCalled();
  });

  it('fires onDownloadRecovered from the recovered banner', () => {
    const { root, ui, calls } = createUi();
    ui.setRecoveredReports([createReport()]);
    click(root.querySelector('.notice--recovered') as HTMLElement, /download them/i);
    expect(calls.onDownloadRecovered).toHaveBeenCalledOnce();
  });
});

describe('GameUi screen switching', () => {
  it('showGame hides every screen and shows the crosshair', () => {
    const { root, ui } = createUi();
    ui.showGame();

    for (const selector of ['.screen--start', '.screen--pause', '.screen--ended', '.screen--crash']) {
      expect(root.querySelector(selector)?.hasAttribute('hidden')).toBe(true);
    }
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(false);
  });

  it('showPause hides the title and reveals the pause menu', () => {
    const { root, ui } = createUi();
    ui.showPause();

    expect(root.querySelector('.screen--pause')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(true);
  });

  it('clears the speed vignette whenever the crosshair goes away', () => {
    // A full-screen darkening left up behind the pause menu would read as the game being broken,
    // so the two "you are playing" indicators come and go together. It is *cleared* rather than
    // merely hidden, so returning to play starts from nothing.
    const { root, ui } = createUi();
    ui.showGame();
    ui.setSpeedVignette(0.2);
    const vignette = root.querySelector('.speed-vignette') as HTMLElement;
    expect(vignette.style.opacity).toBe('0.2');

    ui.showPause();
    expect(vignette.style.opacity).toBe('0');
  });

  it('clamps the vignette rather than letting a bad number through', () => {
    const { root, ui } = createUi();
    const vignette = root.querySelector('.speed-vignette') as HTMLElement;

    ui.setSpeedVignette(5);
    expect(vignette.style.opacity).toBe('1');
    ui.setSpeedVignette(-3);
    expect(vignette.style.opacity).toBe('0');

    // A NaN opacity makes the whole overlay vanish, which reads as the effect breaking - so a
    // non-finite value is ignored rather than written.
    ui.setSpeedVignette(0.4);
    ui.setSpeedVignette(Number.NaN);
    expect(vignette.style.opacity).toBe('0.4');
  });

  it('writes the vignette only when the value actually changes', () => {
    // It is driven every frame, and `easeToward` approaches asymptotically - so a value that has
    // settled must stop touching the DOM, or the overlay is rewritten for ever.
    const { root, ui } = createUi();
    const vignette = root.querySelector('.speed-vignette') as HTMLElement;

    ui.setSpeedVignette(0.25);
    // Something else takes over the attribute, then the same value is set again.
    vignette.style.opacity = '0.123';
    ui.setSpeedVignette(0.25);
    expect(vignette.style.opacity).toBe('0.123');

    // A value that *has* changed is written through.
    ui.setSpeedVignette(0.3);
    expect(vignette.style.opacity).toBe('0.3');
  });

  it('showEnded reveals the ended screen and explains the shutdown', () => {
    const { root, ui } = createUi();
    ui.showEnded();

    expect(root.querySelector('.screen--ended')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--ended')?.textContent).toMatch(/resources released/i);
  });

  it('every transition leaves exactly one screen visible', () => {
    const { root, ui } = createUi();
    const screens = ['.screen--start', '.screen--pause', '.screen--ended', '.screen--crash', '.screen--loading'];

    for (const transition of [
      () => ui.showPause(),
      () => ui.showGame(),
      () => ui.showEnded(),
      () => ui.showStart(),
      () => ui.showCrash(createReport()),
      () => ui.showLoading(),
      () => ui.hideLoading(),
    ]) {
      transition();
      const visible = screens.filter((selector) => !root.querySelector(selector)?.hasAttribute('hidden'));
      expect(visible.length).toBeLessThanOrEqual(1);
    }
  });

  it('returns to where Controls was opened from', () => {
    const { root, ui } = createUi();

    // Opened from the title screen, Back returns to the title screen.
    ui.showStart();
    ui.showControls();
    click(root.querySelector('.screen--menu') as HTMLElement, /^back$/i);
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--menu')?.hasAttribute('hidden')).toBe(true);

    // Opened from the pause menu, Back returns to the pause menu - not the title.
    ui.showPause();
    ui.showControls();
    click(root.querySelector('.screen--menu') as HTMLElement, /^back$/i);
    expect(root.querySelector('.screen--pause')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(true);
  });

  it('returns from About to the title screen', () => {
    const { root, ui } = createUi();
    ui.showAbout();
    click(root.querySelector('.screen--about') as HTMLElement, /^back$/i);
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--about')?.hasAttribute('hidden')).toBe(true);
  });
});

describe('GameUi loading screen', () => {
  it('showLoading hides the title and shows the loading screen, with the crosshair off', () => {
    const { root, ui } = createUi();
    ui.showLoading();

    expect(root.querySelector('.screen--loading')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(true);
  });

  it('hideLoading takes the loading screen down and shows the crosshair', () => {
    const { root, ui } = createUi();
    ui.showLoading();
    ui.hideLoading();

    expect(root.querySelector('.screen--loading')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(false);
  });

  it('stills the glyph for a reduced-motion player, and does not cycle the copy', () => {
    vi.useFakeTimers();
    try {
      const { root, ui } = createUi(FULL_SHA, 'Rooftop — Technical Demo', { ...DEFAULT_SETTINGS, motion: 'reduced' });
      ui.showLoading();

      expect(root.querySelector('.loading__glyph')?.classList.contains('loading__glyph--still')).toBe(true);
      const first = root.querySelector('.loading__text')?.textContent;
      vi.advanceTimersByTime(10_000);
      expect(root.querySelector('.loading__text')?.textContent).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cycles the copy for a full-motion player', () => {
    vi.useFakeTimers();
    try {
      const { root, ui } = createUi();
      ui.showLoading();

      const first = root.querySelector('.loading__text')?.textContent;
      vi.advanceTimersByTime(700);
      expect(root.querySelector('.loading__text')?.textContent).not.toBe(first);

      // Hiding stops the cycle, so a paused game is not cycling copy in the background.
      ui.hideLoading();
      const atHide = root.querySelector('.loading__text')?.textContent;
      vi.advanceTimersByTime(10_000);
      expect(root.querySelector('.loading__text')?.textContent).toBe(atHide);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GameUi crash screen', () => {
  it('summarises the error as the heading', () => {
    const { root, ui } = createUi();
    ui.showCrash(createReport());
    expect(root.querySelector('.screen--crash .screen__heading--error')?.textContent).toBe(
      'Error: simulated failure',
    );
  });

  it('shows the stack trace', () => {
    const { root, ui } = createUi();
    ui.showCrash(createReport());
    expect(root.querySelector('.crash__stack')?.textContent).toContain('simulated failure');
  });

  it('falls back to the message when there is no stack', () => {
    const { root, ui } = createUi();
    ui.showCrash(createReport({ error: 'thrown without a stack' }));
    expect(root.querySelector('.crash__stack')?.textContent).toBe('thrown without a stack');
  });

  it('lists the diagnostic metadata', () => {
    const { root, ui } = createUi();
    ui.showCrash(createReport());
    const meta = root.querySelector('.crash__meta')?.textContent ?? '';

    expect(meta).toContain('game-loop');
    expect(meta).toContain('fatal');
    expect(meta).toContain('1234567');
    expect(meta).toContain('2024-05-01T12:00:00.000Z');
    expect(meta).toContain('demo-roof');
    expect(meta).toContain('120 in 3.0 s');
  });

  it('exposes the loaded report', () => {
    const { ui } = createUi();
    const report = createReport();
    ui.showCrash(report);
    expect(ui.crashReport).toBe(report);
  });

  it('replaces the metadata when a second crash arrives', () => {
    const { root, ui } = createUi();
    ui.showCrash(createReport());
    ui.showCrash(createReport({ source: 'unhandled-rejection', sha: '9'.repeat(40) }));

    const meta = root.querySelector('.crash__meta')?.textContent ?? '';
    expect(meta).toContain('unhandled-rejection');
    expect(meta).toContain('9999999');
    expect(meta).not.toContain('game-loop');
  });

  it('offers download, copy, restart and quit', () => {
    const { root, ui } = createUi();
    ui.showCrash(createReport());

    const labels = [...(root.querySelector('.screen--crash')?.querySelectorAll('button') ?? [])].map(
      (entry) => entry.textContent ?? '',
    );
    expect(labels.join('|')).toMatch(/Download report/i);
    expect(labels.join('|')).toMatch(/Copy report/i);
    expect(labels.join('|')).toMatch(/Restart demo/i);
    expect(labels.join('|')).toMatch(/Quit demo/i);
  });
});

describe('GameUi recovered reports banner', () => {
  it('is hidden when there is nothing to recover', () => {
    const { root, ui } = createUi();
    ui.setRecoveredReports([]);
    expect(root.querySelector('.notice--recovered')?.hasAttribute('hidden')).toBe(true);
  });

  it('names the count and the most recent failure', () => {
    const { root, ui } = createUi();
    ui.setRecoveredReports([createReport(), createReport({ error: new Error('latest failure') })]);

    const banner = root.querySelector('.notice--recovered') as HTMLElement;
    expect(banner.hasAttribute('hidden')).toBe(false);
    expect(banner.textContent).toContain('2 crash reports saved');
    expect(banner.textContent).toContain('latest failure');
  });

  it('uses the singular for a single report', () => {
    const { root, ui } = createUi();
    ui.setRecoveredReports([createReport()]);
    expect(root.querySelector('.notice--recovered')?.textContent).toContain('1 crash report saved');
  });
});

describe('GameUi toast', () => {
  it('shows a message and hides it again', () => {
    vi.useFakeTimers();
    try {
      const { root, ui } = createUi();
      const toast = root.querySelector('.notice--toast') as HTMLElement;
      expect(toast.hasAttribute('hidden')).toBe(true);

      ui.toast('Report downloaded.');
      expect(toast.hasAttribute('hidden')).toBe(false);
      expect(toast.textContent).toBe('Report downloaded.');

      vi.advanceTimersByTime(3000);
      expect(toast.hasAttribute('hidden')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces an existing toast without leaving a stale timer behind', () => {
    vi.useFakeTimers();
    try {
      const { root, ui } = createUi();
      const toast = root.querySelector('.notice--toast') as HTMLElement;

      ui.toast('first');
      vi.advanceTimersByTime(1000);
      ui.toast('second');
      expect(toast.textContent).toBe('second');

      // The first timer would have fired at 3000 ms; the message must survive it.
      vi.advanceTimersByTime(2100);
      expect(toast.hasAttribute('hidden')).toBe(false);

      vi.advanceTimersByTime(1000);
      expect(toast.hasAttribute('hidden')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('destroy clears the pending timer', () => {
    vi.useFakeTimers();
    try {
      const { ui } = createUi();
      ui.toast('bye');
      ui.destroy();
      expect(() => vi.advanceTimersByTime(5000)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GameUi destroy', () => {
  it('empties the root', () => {
    const { root, ui } = createUi();
    ui.destroy();
    expect(root.childElementCount).toBe(0);
  });
});

describe('dom helpers', () => {
  it('el applies class, text and attributes', () => {
    const node = el('div', { className: 'panel', text: 'hello', attrs: { 'data-id': 7, hidden: true } });
    expect(node.className).toBe('panel');
    expect(node.textContent).toBe('hello');
    expect(node.getAttribute('data-id')).toBe('7');
    expect(node.hasAttribute('hidden')).toBe(true);
  });

  it('el skips undefined and false attributes', () => {
    const node = el('div', { attrs: { a: undefined, b: false, c: 'yes' } });
    expect(node.hasAttribute('a')).toBe(false);
    expect(node.hasAttribute('b')).toBe(false);
    expect(node.getAttribute('c')).toBe('yes');
  });

  it('button wires its click handler and is a real submit-safe button', () => {
    const onClick = vi.fn();
    const node = button('Press me', { onClick });

    expect(node.tagName).toBe('BUTTON');
    expect(node.getAttribute('type')).toBe('button');
    node.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('setHidden toggles the hidden attribute', () => {
    const node = el('div');
    setHidden(node, true);
    expect(node.hasAttribute('hidden')).toBe(true);
    setHidden(node, false);
    expect(node.hasAttribute('hidden')).toBe(false);
  });
});

describe('GameUi death overlay', () => {
  it('is hidden until the player dies', () => {
    const { ui } = createUi();
    expect(ui.isDeathVisible).toBe(false);
  });

  it('shows the reason and the respawn note over the running game', () => {
    const { root, ui } = createUi();
    ui.showGame();

    ui.showDeath('YOU FELL', 'Respawning…');

    expect(ui.isDeathVisible).toBe(true);
    expect(root.querySelector('.death__title')?.textContent).toBe('YOU FELL');
    expect(root.querySelector('.death__detail')?.textContent).toBe('Respawning…');
    // The overlay is not a screen: the game is still presented as running.
    expect(root.querySelector('.screen--pause')?.hasAttribute('hidden')).toBe(true);
  });

  it('hides the crosshair while dead and restores it on respawn', () => {
    const { root, ui } = createUi();
    ui.showGame();
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(false);

    ui.showDeath('YOU FELL', 'Respawning…');
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(true);

    ui.hideDeath();
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(false);
  });

  it('does not restore the crosshair when the game is not in play mode', () => {
    const { root, ui } = createUi();
    ui.showPause();
    ui.hideDeath();
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(true);
  });

  it('starting a game clears a leftover overlay', () => {
    const { ui } = createUi();
    ui.showDeath('YOU FELL', 'Respawning…');
    ui.showGame();
    expect(ui.isDeathVisible).toBe(false);
  });

  it('is announced politely to assistive technology', () => {
    const { root } = createUi();
    const overlay = root.querySelector('.death');
    expect(overlay?.getAttribute('role')).toBe('status');
    expect(overlay?.getAttribute('aria-live')).toBe('polite');
  });
});

describe('the results screen', () => {
  const RESULT = {
    seconds: 62.5,
    collected: 6,
    collectibleCount: 8,
    splits: [
      { checkpoint: 0, seconds: 10 },
      { checkpoint: 1, seconds: 25.5 },
    ],
    improved: true,
    bestSeconds: 62.5,
  };

  it('shows the time, the record and the splits', () => {
    const { root, ui } = createUi();
    ui.showComplete(RESULT);

    const screen = root.querySelector('.screen--complete');
    expect(screen?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.complete__time')?.textContent).toBe('1:02.50');
    expect(root.querySelector('.complete__best')?.textContent).toBe('NEW BEST');
    expect(screen?.textContent).toContain('6 / 8');
    expect(root.querySelectorAll('.complete__split')).toHaveLength(2);
    expect(root.querySelectorAll('.complete__split')[0]?.textContent).toContain('CP1');
    expect(root.querySelectorAll('.complete__split')[0]?.textContent).toContain('0:10.00');
  });

  it('says what the record is when the run did not beat it', () => {
    const { root, ui } = createUi();
    ui.showComplete({ ...RESULT, seconds: 90, improved: false });
    expect(root.querySelector('.complete__best')?.textContent).toBe('BEST 1:02.50');
  });

  it('offers another run and the main menu', () => {
    const { root, ui, calls } = createUi();
    ui.showComplete(RESULT);

    click(root.querySelector('.screen--complete') as HTMLElement, /run it again/i);
    expect(calls.onRestart).toHaveBeenCalledOnce();

    ui.showComplete(RESULT);
    click(root.querySelector('.screen--complete') as HTMLElement, /main menu/i);
    expect(calls.onMainMenu).toHaveBeenCalledOnce();
  });

  it('hides the crosshair while it is up', () => {
    const { root, ui } = createUi();
    ui.showGame();
    ui.showComplete(RESULT);
    expect(root.querySelector('.crosshair')?.hasAttribute('hidden')).toBe(true);
  });
});

describe('the account entry points', () => {
  // **These buttons appear in both menus, and this changed on purpose.**
  //
  // V2.5.2 put them on the title screen only; V2.5.3 moved them to the pause menu only, on the
  // reasoning that accounts are session management. V2.5.6 reverses that: a player who has not
  // started a run still wants to sign in, and the prototype with one obvious entry point per menu
  // was worse than two. What matters now is that the two sets are *identical* - same labels,
  // same handlers, same visibility rules - so the feature cannot drift between one menu and the
  // other. These tests pin that, because "which menu" is exactly what a refactor moves.
  const LABELS = [/^register$/i, /^log in$/i, /^my account$/i, /^log out$/i];
  const textOf = (scope: HTMLElement): string[] =>
    [...scope.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());

  it('offers the account buttons in the pause menu and on the title screen', () => {
    const { root } = createUi();
    for (const screen of ['.screen--start', '.screen--pause']) {
      const scope = root.querySelector(screen) as HTMLElement;
      for (const label of LABELS) {
        expect(
          textOf(scope).some((text) => label.test(text)),
          `${String(label)} in ${screen}`,
        ).toBe(true);
      }
    }
  });

  it('gives each menu its own identical set, rather than sharing nodes', () => {
    // A DOM node has one parent, so the two menus cannot share one set - and if they somehow did,
    // the second menu would be missing its buttons entirely.
    const { root } = createUi();
    const start = [...(root.querySelector('.screen--start') as HTMLElement).querySelectorAll('button')];
    const pause = [...(root.querySelector('.screen--pause') as HTMLElement).querySelectorAll('button')];
    const shared = start.filter((node) => pause.includes(node));
    expect(shared, 'no button belongs to both menus').toHaveLength(0);
  });

  it('applies the auth state to every menu at once', () => {
    // The visibility rule is one rule, not one per menu: signing in must update both copies, or
    // the player is logged in on one screen and logged out on the other.
    const { ui, root } = createUi();
    const visibleIn = (scope: HTMLElement, label: RegExp): boolean =>
      [...scope.querySelectorAll('button')]
        .filter((b) => label.test(b.textContent ?? ''))
        .some((b) => !b.hasAttribute('hidden'));

    ui.setAccount(null);
    for (const screen of ['.screen--start', '.screen--pause']) {
      const scope = root.querySelector(screen) as HTMLElement;
      expect(visibleIn(scope, /^register$/i), `register visible on ${screen}`).toBe(true);
      expect(visibleIn(scope, /^my account$/i), `my account hidden on ${screen}`).toBe(false);
    }

    ui.setAccount({ uid: '1', uidFormatted: '000000001', login: 'tester', username: 'user1' });
    for (const screen of ['.screen--start', '.screen--pause']) {
      const scope = root.querySelector(screen) as HTMLElement;
      expect(visibleIn(scope, /^register$/i), `register hidden on ${screen}`).toBe(false);
      expect(visibleIn(scope, /^my account$/i), `my account visible on ${screen}`).toBe(true);
    }
  });

  it('shows Register and Log in when logged out, and My Account when logged in', () => {
    const { ui, root } = createUi();
    const pause = root.querySelector('.screen--pause') as HTMLElement;
    const visible = (label: RegExp): boolean =>
      [...pause.querySelectorAll('button')]
        .filter((b) => label.test(b.textContent ?? ''))
        .some((b) => !b.hasAttribute('hidden'));

    ui.setAccount(null);
    expect(visible(/^register$/i)).toBe(true);
    expect(visible(/^log in$/i)).toBe(true);
    expect(visible(/^my account$/i)).toBe(false);

    ui.setAccount({ uid: '1', uidFormatted: '000000001', login: 'tester', username: 'user1' });
    expect(visible(/^register$/i)).toBe(false);
    expect(visible(/^log in$/i)).toBe(false);
    expect(visible(/^my account$/i)).toBe(true);
    expect(visible(/^log out$/i)).toBe(true);
  });

  it('does not navigate away when the auth state changes', () => {
    // **The bug this is for.** `setAccount(null)` called `showAccount(null)`, which called
    // `onBack()` - so the boot-time session check, which finds no session for anybody who is not
    // logged in, walked the player off whatever screen they were on. A state change must not
    // move the player.
    const { ui, root } = createUi();
    ui.showAbout();
    const about = root.querySelector('.screen--about') as HTMLElement;
    expect(about.hasAttribute('hidden')).toBe(false);

    ui.setAccount(null);
    expect(about.hasAttribute('hidden'), 'still on About').toBe(false);
    expect(root.querySelector('.screen--start')?.hasAttribute('hidden')).toBe(true);
  });

  it('returns to the menu the account panel was opened from', () => {
    // **The bug duplicating the buttons exposes.** `main.ts` used to call `ui.showPause()` after
    // login, register and logout, because the buttons only existed in the pause menu. With them
    // on the title screen as well, that would drop a player who signed in before starting a run
    // onto a "PAUSED" screen with a Resume button and no run behind it. `goBack` returns to
    // whichever menu owns the entry that was pressed.
    const { ui, root } = createUi();
    const start = root.querySelector('.screen--start') as HTMLElement;
    const pause = root.querySelector('.screen--pause') as HTMLElement;

    // From the title screen...
    ui.showStart();
    ui.openLogin();
    ui.goBack();
    expect(start.hasAttribute('hidden'), 'back on the title screen').toBe(false);
    expect(pause.hasAttribute('hidden'), 'not the pause menu').toBe(true);

    // ...and from the pause menu.
    ui.showPause();
    ui.openRegister();
    ui.goBack();
    expect(pause.hasAttribute('hidden'), 'back on the pause menu').toBe(false);
  });

  it('opens only the account view that was asked for', () => {
    const { ui, root } = createUi();
    const account = root.querySelector('.screen--account') as HTMLElement;
    expect(account, 'the account screen exists').not.toBeNull();

    ui.openLogin();
    const views = [...account.querySelectorAll('.account__view')];
    expect(views.length).toBe(4);
    // **Exactly one visible.** All four used to stack: `.account .account__view { display: grid }`
    // outranks the browser's `[hidden]`, so `setHidden` did nothing.
    expect(views.filter((v) => !v.hasAttribute('hidden'))).toHaveLength(1);
    expect(account.querySelector('.account__view')?.textContent).toContain('LOG IN');
  });

  it('is a full screen, so its controls can receive pointer events', () => {
    // `#ui-root` is `pointer-events: none` and re-enables only `.screen`; a bare `.panel` is
    // unclickable. jsdom has no layout, so this asserts the class contract the CSS depends on.
    const { ui, root } = createUi();
    ui.openRegister();
    const panel = root.querySelector('.screen--account');
    expect(panel).not.toBeNull();
    expect(panel?.classList.contains('screen')).toBe(true);
  });

  it('opens each form empty, rather than showing the last attempt', () => {
    // **Found in a browser, not by reading the code.** Leaving Register and coming back kept the
    // old login and all nineteen characters of the old password, so the next attempt failed with
    // "Passwords have to match." against a password nobody had typed - and a password that
    // survives a closed form is a small smell on a shared machine.
    const { ui, root } = createUi();

    // Scoped to the REGISTER view: the MY ACCOUNT view has its own username editor, which this
    // rule is not about and which `openRegister` rightly leaves alone.
    const registerView = (): HTMLElement => {
      const view = [...root.querySelectorAll<HTMLElement>('.account__view')].find((node) =>
        (node.textContent ?? '').includes('REGISTER'),
      );
      if (!view) throw new Error('the register view is missing');
      return view;
    };

    ui.openRegister();
    const fields = [...registerView().querySelectorAll<HTMLInputElement>('input')];
    expect(fields.length, 'the register form has fields to fill').toBe(3);
    for (const field of fields) field.value = 'stale-value';

    ui.openLogin();
    ui.openRegister();
    expect(
      fields.filter((field) => field.value === 'stale-value'),
      'no field still holds the previous attempt',
    ).toHaveLength(0);
  });

  it('keeps the username editor hidden until Edit is pressed', () => {
    // V2.5.5. The editor was in the DOM and marked hidden from the start, but `[hidden]` lost the
    // cascade to `.account__editor { display: grid }` - so the field and its Confirm/Cancel
    // buttons sat under the username permanently. The CSS half of the fix is pinned separately,
    // in `tests/ui/hidden.test.ts`, because jsdom does not apply stylesheets and cannot see it.
    const { ui, root } = createUi();
    ui.setAccount({ uid: '1', uidFormatted: '000000001', login: 'tester', username: 'user1' });
    ui.openAccount();

    const editor = root.querySelector('.account__editor') as HTMLElement;
    expect(editor, 'the editor exists').not.toBeNull();
    expect(editor.hasAttribute('hidden'), 'hidden before Edit').toBe(true);

    click(editor.closest('.account__view') as HTMLElement, /^edit$/i);
    expect(editor.hasAttribute('hidden'), 'shown after Edit').toBe(false);

    click(editor, /^cancel$/i);
    expect(editor.hasAttribute('hidden'), 'hidden again after Cancel').toBe(true);
  });

  it('closes the username editor once a change is confirmed', () => {
    const { ui, root, calls } = createUi();
    ui.setAccount({ uid: '1', uidFormatted: '000000001', login: 'tester', username: 'user1' });
    ui.openAccount();

    const editor = root.querySelector('.account__editor') as HTMLElement;
    click(editor.closest('.account__view') as HTMLElement, /^edit$/i);
    expect(editor.hasAttribute('hidden')).toBe(false);

    const input = editor.querySelector('input') as HTMLInputElement;
    input.value = 'nightrunner';
    click(editor, /^confirm$/i);

    // The request went out...
    expect(calls.onAccountSetUsername).toHaveBeenCalledWith('nightrunner');
    // ...and the editor is put away while it is in flight, not left open over the username.
    expect(editor.hasAttribute('hidden'), 'hidden after Confirm').toBe(true);
  });
});
