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
 * Use `receiver = undefined` for plain platform functions like `fetch` that a browser
 * rejects when called as methods; use the owning object for methods like
 * `AudioContext.createGain()` or `URL.createObjectURL()`.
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

/** Wraps a platform function that must be called as a plain function (for example `fetch`). */
export function plainFunctionStub<T extends AnyFunction>(
  implementation: T,
  name = 'function',
): T {
  return methodStub(undefined, implementation, name);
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
