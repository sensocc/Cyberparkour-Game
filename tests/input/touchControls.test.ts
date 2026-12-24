// @vitest-environment jsdom
//
// The touch layer is the mobile browser boundary. jsdom has `PointerEvent` (so the events the code
// listens for exist) but not pointer capture, which is exactly why the class tracks gestures by
// `pointerId` with window-level listeners - the tests exercise that path directly.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { InputState } from '../../src/input/inputState.js';
import { STICK_RADIUS, TouchControls, stickAxes, stickThumbOffset } from '../../src/input/touchControls.js';

function pointer(type: string, pointerId: number, x: number, y: number): PointerEvent {
  return new PointerEvent(type, { pointerId, clientX: x, clientY: y, bubbles: true });
}

interface Harness {
  readonly input: InputState;
  readonly target: HTMLElement;
  readonly controls: TouchControls;
  readonly stick: HTMLElement;
  readonly stickThumb: HTMLElement;
  readonly look: HTMLElement;
  readonly button: (action: string) => HTMLElement;
}

function createHarness(lookSensitivity = 1): Harness {
  document.body.innerHTML = '';
  const target = document.createElement('div');
  document.body.append(target);

  const input = new InputState();
  const controls = new TouchControls({ target, input, lookSensitivity });
  controls.attach();

  const stick = controls.element.querySelector('.touch__stick') as HTMLElement;
  const stickThumb = controls.element.querySelector('.touch__stick-thumb') as HTMLElement;
  const look = controls.element.querySelector('.touch__look') as HTMLElement;
  const button = (action: string): HTMLElement =>
    controls.buttons.get(action as never) as HTMLElement;

  return { input, target, controls, stick, stickThumb, look, button };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('stickAxes', () => {
  it('is neutral at rest and inside the deadzone', () => {
    expect(stickAxes(0, 0)).toEqual({ forward: 0, right: 0 });
    expect(stickAxes(STICK_RADIUS * 0.1, 0)).toEqual({ forward: 0, right: 0 });
  });

  it('maps a full tilt to unit axes', () => {
    expect(stickAxes(0, -STICK_RADIUS).forward).toBeCloseTo(1, 6);
    expect(stickAxes(STICK_RADIUS, 0).right).toBeCloseTo(1, 6);
    expect(stickAxes(0, STICK_RADIUS).forward).toBeCloseTo(-1, 6);
  });

  it('gives a half tilt less than full, rather than a switch', () => {
    const half = stickAxes(0, -STICK_RADIUS / 2);
    expect(half.forward).toBeGreaterThan(0);
    expect(half.forward).toBeLessThan(1);
  });

  it('clamps a diagonal to the unit circle', () => {
    const corner = stickAxes(STICK_RADIUS, -STICK_RADIUS);
    expect(Math.hypot(corner.forward, corner.right)).toBeCloseTo(1, 6);
  });
});

describe('stickThumbOffset', () => {
  it('follows the finger inside the ring, and stops at its edge', () => {
    expect(stickThumbOffset(0, 0)).toEqual({ x: 0, y: 0 });
    expect(stickThumbOffset(24, -10)).toEqual({ x: 24, y: -10 });
    // A full-tilt finger would be well past the ring; the thumb stops at the ring's edge.
    const edge = stickThumbOffset(STICK_RADIUS, 0);
    expect(edge.x).toBeCloseTo(STICK_RADIUS, 6);
    expect(edge.y).toBeCloseTo(0, 6);
  });
});

describe('TouchControls', () => {
  it('moves the thumb with the finger, and recentres it on release', () => {
    const { input, stick, stickThumb } = createHarness();
    stick.dispatchEvent(pointer('pointerdown', 1, 100, 100));
    expect(stickThumb.style.transform).toBe('translate(0px, 0px)');

    window.dispatchEvent(pointer('pointermove', 1, 100, 100 - STICK_RADIUS));
    expect(stickThumb.style.transform).toContain(`translate(0px, ${-STICK_RADIUS}px)`);
    expect(input.moveInput.forward).toBeCloseTo(1, 6);

    window.dispatchEvent(pointer('pointerup', 1, 100, 100 - STICK_RADIUS));
    expect(stickThumb.style.transform).toBe('translate(0px, 0px)');
  });

  it('steers from a stick drag and recentres on release', () => {
    const { input, stick } = createHarness();
    stick.dispatchEvent(pointer('pointerdown', 1, 100, 100));
    window.dispatchEvent(pointer('pointermove', 1, 100, 100 - STICK_RADIUS));

    expect(input.moveInput.forward).toBeCloseTo(1, 6);

    window.dispatchEvent(pointer('pointerup', 1, 100, 100 - STICK_RADIUS));
    expect(input.moveInput.forward).toBe(0);
  });

  it('ignores a second thumb on the stick rather than merging it', () => {
    const { input, stick } = createHarness();
    stick.dispatchEvent(pointer('pointerdown', 1, 100, 100));
    stick.dispatchEvent(pointer('pointerdown', 2, 200, 200));

    window.dispatchEvent(pointer('pointermove', 2, 200, 200 - STICK_RADIUS));
    expect(input.moveInput).toMatchObject({ forward: 0, right: 0 });

    window.dispatchEvent(pointer('pointermove', 1, 100, 100 - STICK_RADIUS));
    expect(input.moveInput.forward).toBeCloseTo(1, 6);
  });

  it('feeds a look drag through the pointer delta, scaled by sensitivity', () => {
    const { input, look, controls } = createHarness(2);
    look.dispatchEvent(pointer('pointerdown', 1, 500, 400));
    window.dispatchEvent(pointer('pointermove', 1, 507, 396));

    expect(input.consumePointerDelta()).toEqual({ dx: 14, dy: -8 });

    // A second look pointer tracks independently; the first's delta is already consumed.
    controls.setLookSensitivity(1);
    look.dispatchEvent(pointer('pointerdown', 2, 10, 10));
    window.dispatchEvent(pointer('pointermove', 2, 13, 18));
    expect(input.consumePointerDelta()).toEqual({ dx: 3, dy: 8 });
  });

  it('holds a button for the duration of the press', () => {
    const { input, button } = createHarness();
    const jump = button('jump');
    jump.dispatchEvent(pointer('pointerdown', 1, 0, 0));
    expect(input.moveInput.jump).toBe(true);

    window.dispatchEvent(pointer('pointerup', 1, 0, 0));
    expect(input.moveInput.jump).toBe(false);
  });

  it('lights a button up while it is held and dims it on release', () => {
    const { button } = createHarness();
    const jump = button('jump');
    jump.dispatchEvent(pointer('pointerdown', 1, 0, 0));
    expect(jump.classList.contains('touch__button--pressed')).toBe(true);

    window.dispatchEvent(pointer('pointerup', 1, 0, 0));
    expect(jump.classList.contains('touch__button--pressed')).toBe(false);
  });

  it('queues a UI action on the press edge only', () => {
    const { input, button } = createHarness();
    button('interact').dispatchEvent(pointer('pointerdown', 1, 0, 0));
    button('interact').dispatchEvent(pointer('pointerdown', 2, 0, 0));
    expect(input.consumeActions()).toEqual(['interact']);

    window.dispatchEvent(pointer('pointerup', 1, 0, 0));
    expect(input.consumeActions()).toEqual([]);
  });

  it('marks the root while attached, so the stylesheet can move the HUD out of the thumbs\' way', () => {
    // **The other half of the mobile overlap.** The stick owns the bottom-left and the buttons own
    // the bottom-right, and the play HUD's panel and pickup hint were sitting in exactly those
    // corners: 8,448 px² of stick-over-vitals and 1,200 px² of buttons-over-hint at 844x390. The
    // layer cannot move its own controls (a D-pad in the middle is not a D-pad), so it advertises
    // itself and the CSS relocates the HUD. The marker must come off on detach, or a torn-down
    // session leaves a desktop layout with phone margins.
    const { target, controls } = createHarness();

    expect(target.classList.contains('ui--touch')).toBe(true);

    controls.detach();
    expect(target.classList.contains('ui--touch')).toBe(false);
  });

  it('releases everything on detach', () => {
    const { input, controls, stick, button } = createHarness();
    stick.dispatchEvent(pointer('pointerdown', 1, 100, 100));
    window.dispatchEvent(pointer('pointermove', 1, 100, 100 - STICK_RADIUS));
    button('crouch').dispatchEvent(pointer('pointerdown', 2, 0, 0));

    controls.detach();
    expect(input.moveInput).toMatchObject({ forward: 0, crouch: false });
    expect(controls.element.isConnected).toBe(false);
  });
});

describe('TouchControls.setContext', () => {
  it('relabels the interact button and lights it up', () => {
    const { controls, button } = createHarness();
    const interact = button('interact');

    controls.setContext({ interactLabel: 'CALL', floors: [] });
    expect(interact.textContent).toBe('CALL');
    expect(interact.classList.contains('touch__button--active')).toBe(true);

    controls.setContext({ interactLabel: null, floors: [] });
    expect(interact.textContent).toBe('USE');
    expect(interact.classList.contains('touch__button--active')).toBe(false);
  });

  it('builds one floor button per floor and hides the bar when empty', () => {
    const { controls } = createHarness();
    const bar = controls.element.querySelector('.touch__floors') as HTMLElement;

    controls.setContext({
      interactLabel: null,
      floors: [
        { action: 'liftUp', label: 'UP' },
        { action: 'liftDown', label: 'DOWN' },
      ],
    });
    expect(bar.hidden).toBe(false);
    expect(bar.querySelectorAll('button')).toHaveLength(2);

    controls.setContext({ interactLabel: null, floors: [] });
    expect(bar.hidden).toBe(true);
    expect(bar.querySelectorAll('button')).toHaveLength(0);
  });

  it('does not rebuild the floor bar when the list is unchanged', () => {
    const { controls } = createHarness();
    const bar = controls.element.querySelector('.touch__floors') as HTMLElement;
    const pair = [
      { action: 'liftUp' as const, label: 'UP' },
      { action: 'liftDown' as const, label: 'DOWN' },
    ];
    controls.setContext({ interactLabel: null, floors: pair });
    const first = bar.querySelector('button');

    controls.setContext({ interactLabel: null, floors: pair });
    expect(bar.querySelector('button')).toBe(first);
  });
});

import { methodStub } from '../helpers/platform.js';

describe('TouchControls fullscreen button', () => {
  function stubFullscreen(options: { supported?: boolean; element?: Element | null } = {}): {
    request: ReturnType<typeof vi.fn>;
    exit: ReturnType<typeof vi.fn>;
  } {
    const request = vi.fn(() => undefined);
    const exit = vi.fn(() => undefined);
    if (options.supported) {
      Object.defineProperty(document.documentElement, 'requestFullscreen', {
        configurable: true,
        value: methodStub(document.documentElement, request, 'Element.requestFullscreen'),
      });
    } else {
      Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
    }
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: methodStub(document, exit, 'Document.exitFullscreen'),
    });
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: options.element ?? null,
    });
    return { request, exit };
  }

  afterEach(() => {
    Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
    Reflect.deleteProperty(document, 'exitFullscreen');
    Reflect.deleteProperty(document, 'fullscreenElement');
  });

  it('is absent where fullscreen is not supported', () => {
    stubFullscreen({ supported: false });
    const { controls } = createHarness();
    expect(controls.element.querySelector('.touch__fullscreen')).toBeNull();
  });

  it('enters and leaves fullscreen on tap', () => {
    const { request, exit } = stubFullscreen({ supported: true });
    const { controls } = createHarness();
    const button = controls.element.querySelector('.touch__fullscreen') as HTMLButtonElement;

    button.click();
    expect(request).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.body });
    button.click();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('relabels and toggles its state class on fullscreenchange', () => {
    stubFullscreen({ supported: true });
    const { controls } = createHarness();
    const button = controls.element.querySelector('.touch__fullscreen') as HTMLButtonElement;
    expect(button.textContent).toBe('FULL');

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.body });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(button.textContent).toBe('EXIT');
    expect(button.classList.contains('touch__fullscreen--on')).toBe(true);

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(button.textContent).toBe('FULL');
    expect(button.classList.contains('touch__fullscreen--on')).toBe(false);
  });
});
