/**
 * Browser-shaped stubs for platform globals.
 *
 * An arrow function ignores `this`, so a test stub that expects a real browser method can
 * hide an `Illegal invocation` bug for versions (V2.5.4's captured `fetch`). These helpers
 * produce functions that check their receiver and throw `TypeError: Illegal invocation`
 * when called the wrong way, matching what a real browser API does.
 */

type AnyFunction = (...args: any[]) => unknown;

/**
 * Wraps `implementation` so it only runs when called with `receiver` as `this`.
 *
 * Use the owning object for methods like `AudioContext.createGain()` or
 * `URL.createObjectURL()`; use `plainFunctionStub` for global functions such as
 * `fetch` that browsers allow either detached or as a `Window` method.
 */
export function methodStub<T extends AnyFunction>(
  receiver: unknown,
  implementation: T,
  name = 'platform method',
): T {
  function guarded(this: unknown, ...args: Parameters<T>): ReturnType<T> {
    if (this !== receiver) {
      const got = this === undefined ? 'undefined' : 'an unexpected receiver';
      throw new TypeError(`Illegal invocation: ${name} called with ${got}`);
    }
    return implementation.apply(this, args) as ReturnType<T>;
  }
  return guarded as unknown as T;
}

/**
 * Wraps a global function such as `fetch`: both a plain call (`fetch(url)`, this undefined) and a
 * `Window` method call (`globalThis.fetch(url)`) are accepted, as browsers accept both; calling it
 * as a method of any other object throws `Illegal invocation`.
 */
export function plainFunctionStub<T extends AnyFunction>(
  implementation: T,
  name = 'function',
): T {
  function guarded(this: unknown, ...args: Parameters<T>): ReturnType<T> {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError(`Illegal invocation: ${name} called with an unexpected receiver`);
    }
    return implementation.apply(this, args) as ReturnType<T>;
  }
  return guarded as unknown as T;
}

/**
 * Builds an object whose methods check they were called on that object, as browser interfaces
 * do. `methods` receives the object under construction so implementations can close over it.
 */
export function methodSensitiveObject<T extends Record<string, any>>(
  methods: (object: T) => Record<string, AnyFunction>,
): T {
  const object = {} as T;
  const implementations = methods(object);
  for (const [name, implementation] of Object.entries(implementations)) {
    (object as Record<string, unknown>)[name] = methodStub(object, implementation, name);
  }
  return object;
}
