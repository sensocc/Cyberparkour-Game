import { describe, expect, it, vi } from 'vitest';

import {
  methodSensitiveObject,
  methodStub,
  plainFunctionStub,
} from './platform.js';

describe('browser-shaped platform stubs', () => {
  it('plainFunctionStub allows plain and Window calls and rejects another receiver', async () => {
    const impl = vi.fn(async () => 'ok');
    const stub = plainFunctionStub(impl, 'fetch');
    await expect(stub()).resolves.toBe('ok');
    await expect(stub.call(globalThis)).resolves.toBe('ok');
    expect(() => ({ stub }).stub()).toThrow(/Illegal invocation/);
  });

  it('methodStub runs only on its owning receiver and rejects a detached call', () => {
    const receiver = { method: undefined as unknown as (value: number) => number };
    receiver.method = methodStub(receiver, (value: number) => value + 1, 'receiver.method');
    expect(receiver.method(1)).toBe(2);
    const detached = receiver.method;
    expect(() => detached(1)).toThrow(/Illegal invocation/);
    expect(() => receiver.method.call({}, 1)).toThrow(/Illegal invocation/);
  });

  it('methodSensitiveObject gives every method the receiver check', () => {
    const node = methodSensitiveObject<{ connect: () => string }>(() => ({
      connect: () => 'connected',
    }));
    expect(node.connect()).toBe('connected');
    const detached = node.connect;
    expect(() => detached()).toThrow(/Illegal invocation/);
  });
});
