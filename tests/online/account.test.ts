// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { AccountClient, AccountError, messageFor, type Account } from '../../src/online/account.js';
import { AccountController, describeAccountError } from '../../src/online/accountController.js';
import { methodStub, plainFunctionStub } from '../helpers/platform.js';

const ACCOUNT: Account = {
  uid: '1',
  uidFormatted: '000000001',
  login: 'tester',
  username: 'user1',
};

/** A fetch stub that records the request and answers with `body`/`status`. */
function fakeFetch(body: unknown, status = 200): {
  fetch: typeof fetch;
  calls: { url: string; init: RequestInit }[];
} {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = plainFunctionStub(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }, 'fetch') as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

describe('AccountClient', () => {
  it('posts credentials and returns the account', async () => {
    const { fetch, calls } = fakeFetch({ account: ACCOUNT });
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });

    await expect(client.login('tester', 'password-1')).resolves.toEqual(ACCOUNT);
    expect(calls[0]?.url).toBe('https://api.test/api/auth/login');
    expect(calls[0]?.init.method).toBe('POST');
    // **The cookie has to travel**, or the very next request would be logged out.
    expect(calls[0]?.init.credentials).toBe('include');
  });

  it('never puts a token or a hash in the body', async () => {
    const { fetch, calls } = fakeFetch({ account: ACCOUNT });
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });
    await client.login('tester', 'password-1');
    const body = String(calls[0]?.init.body);
    expect(JSON.parse(body)).toEqual({ login: 'tester', password: 'password-1' });
  });

  it('maps an error code to a stable message', async () => {
    const { fetch } = fakeFetch({ error: { code: 'login_taken' } }, 409);
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });
    await expect(client.register('taken', 'password-1', 'password-1')).rejects.toMatchObject({
      code: 'login_taken',
    });
    await expect(client.register('taken', 'password-1', 'password-1')).rejects.toThrow(
      'This login is already taken.',
    );
  });

  it('does not leak the server message verbatim', async () => {
    // The copy the player reads is chosen client-side from the code, so a hostile server
    // cannot inject text into the dialog.
    const { fetch } = fakeFetch(
      { error: { code: 'bad_credentials', message: '<script>evil</script>' } },
      401,
    );
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });
    await expect(client.login('a', 'b')).rejects.toThrow('Incorrect login or password.');
  });

  it('turns a network failure into a readable error rather than a crash', async () => {
    const transportError = new TypeError('Failed to fetch');
    const failing = plainFunctionStub(async () => {
      throw transportError;
    }, 'fetch') as unknown as typeof fetch;
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: failing });
    const caught = await client.login('a', 'b').catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: 'network' });
    expect((caught as Error).cause).toBe(transportError);
  });

  it('classifies timeout and abort rejections separately from transport failures', async () => {
    for (const name of ['TimeoutError', 'AbortError']) {
      const cause = new DOMException('The operation was aborted', name);
      const failing = plainFunctionStub(async () => {
        throw cause;
      }, 'fetch') as unknown as typeof fetch;
      const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: failing });
      const caught = await client.login('a', 'b').catch((error: unknown) => error);
      expect(caught, name).toMatchObject({ code: 'timeout' });
      expect((caught as Error).message).toBe(
        'The request timed out or was cancelled. Check your connection and try again.',
      );
      expect((caught as Error).cause).toBe(cause);
    }
  });

  it('treats "not authenticated" as a null account, not an error', async () => {
    const { fetch } = fakeFetch({ error: { code: 'not_authenticated' } }, 401);
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });
    await expect(client.me()).resolves.toBeNull();
  });

  it('swallows a failed logout so local state is always cleared', async () => {
    const failing = plainFunctionStub(async () => {
      throw new TypeError('offline');
    }, 'fetch') as unknown as typeof fetch;
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: failing });
    await expect(client.logout()).resolves.toBeUndefined();
  });

  it('calls fetch as a plain function, the way a browser insists on', async () => {
    // **The bug V2.5.4 is for, and why every test above missed it.**
    //
    // The stubs above are arrow functions, which do not care what `this` is - so storing one and
    // calling `this.fetchImpl(...)` worked in jsdom and failed in every real browser. A real
    // `window.fetch` is a method of `Window`: called as a property of another object it throws
    // `TypeError: Illegal invocation`, which `request()` catches and reports as "Cannot reach
    // the server". Registration was therefore impossible on the deployed site while curl
    // against the same endpoint returned 200.
    //
    // This stub refuses to run unless it is called with `this` undefined, which is the contract
    // an arrow-wrapped call satisfies and a method call does not.
    const calls: string[] = [];
    function strictFetch(this: unknown, url: string): Promise<Response> {
      if (this !== undefined) throw new TypeError("Failed to execute 'fetch': Illegal invocation");
      calls.push(url);
      return Promise.resolve(
        new Response(JSON.stringify({ account: ACCOUNT }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    const client = new AccountClient({
      baseUrl: 'https://api.test',
      fetchImpl: strictFetch as unknown as typeof fetch,
    });
    await expect(client.register('tester', 'password-1', 'password-1')).resolves.toEqual(ACCOUNT);
    expect(calls).toEqual(['https://api.test/api/auth/register']);
  });

  it('sends no content-type when there is no body', async () => {
    // **The second bug in the same function.** Every request set `content-type: application/json`,
    // including the bodyless logout POST - which Fastify rejects outright with
    // `FST_ERR_CTP_EMPTY_JSON_BODY` ("Body cannot be empty when content-type is set to
    // 'application/json'"). Measured with curl: 200 without the header, 400 with it. The player
    // looked logged out while the session cookie and its server row survived.
    const { fetch, calls } = fakeFetch({ ok: true });
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });

    await client.logout();
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['content-type'], 'no content-type on a bodyless request').toBeUndefined();
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('still sends content-type when there is a body', async () => {
    const { fetch, calls } = fakeFetch({ account: ACCOUNT });
    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch });
    await client.login('tester', 'password-1');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['content-type']).toBe('application/json');
  });

  it('gives up on a request that never settles', async () => {
    // **A hung fetch used to disable the form for the rest of the session.** The panel turns
    // `busy` on before the call and clears it in `.finally`; a request that never settles never
    // reaches `.finally`, so every submit stayed disabled with no error and no way out but a
    // reload. A real abort is simulated by rejecting when `init.signal` fires.
    let observedSignal: AbortSignal | undefined;
    const hanging = plainFunctionStub((_url: string, init: RequestInit) => {
      observedSignal = init.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new DOMException('The operation timed out', 'TimeoutError'));
        });
      });
    }, 'fetch') as unknown as typeof fetch;

    const client = new AccountClient({
      baseUrl: 'https://api.test',
      fetchImpl: hanging,
      // A short deadline so the test does not wait fifteen seconds.
      timeoutMs: 20,
    });

    // The old invariant expected `network` here because request() collapsed aborts into network;
    // that is exactly the coarse classification #10 fixes, so the expected code is now `timeout`.
    await expect(client.login('tester', 'password-1')).rejects.toMatchObject({ code: 'timeout' });
    // The request really carried a signal, rather than relying on the browser's own timeout.
    expect(observedSignal).toBeInstanceOf(AbortSignal);
  });

  it('classifies a timeout while reading the response body', async () => {
    const cause = new DOMException('The operation timed out', 'TimeoutError');
    const response = { ok: true, status: 200 } as { ok: boolean; status: number; text: () => Promise<string> };
    response.text = methodStub(response, () => Promise.reject(cause), 'Response.text');
    const bodyFails = plainFunctionStub(async () => response, 'fetch') as unknown as typeof fetch;

    const client = new AccountClient({ baseUrl: 'https://api.test', fetchImpl: bodyFails });
    const caught = await client.login('tester', 'password-1').catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: 'timeout' });
    expect((caught as Error).cause).toBe(cause);
  });
});

describe('AccountController', () => {
  it('notifies subscribers on login and logout', async () => {
    const { fetch } = fakeFetch({ account: ACCOUNT });
    const controller = new AccountController(
      new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch }),
    );

    const seen: (Account | null)[] = [];
    controller.subscribe((account) => seen.push(account));
    // Subscribing delivers the current state immediately, so the menu never starts blank.
    expect(seen).toEqual([null]);

    await controller.login('tester', 'password-1');
    expect(controller.loggedIn).toBe(true);
    expect(seen.at(-1)).toEqual(ACCOUNT);
  });

  it('clears local state even when the server logout fails', async () => {
    const failing = plainFunctionStub(async (url: string) => {
      if (String(url).includes('logout')) throw new TypeError('offline');
      return new Response(JSON.stringify({ account: ACCOUNT }), { status: 200 });
    }, 'fetch') as unknown as typeof fetch;

    const controller = new AccountController(
      new AccountClient({ baseUrl: 'https://api.test', fetchImpl: failing }),
    );
    await controller.login('tester', 'password-1');
    expect(controller.loggedIn).toBe(true);

    await controller.logout();
    expect(controller.loggedIn).toBe(false);
  });

  it('renders "cannot reach the server" as logged out rather than throwing', async () => {
    const failing = plainFunctionStub(async () => {
      throw new TypeError('offline');
    }, 'fetch') as unknown as typeof fetch;
    const controller = new AccountController(
      new AccountClient({ baseUrl: 'https://api.test', fetchImpl: failing }),
    );
    await expect(controller.restore()).resolves.toBeNull();
    expect(controller.loggedIn).toBe(false);
  });

  it('restores a live session at boot', async () => {
    const { fetch } = fakeFetch({ account: ACCOUNT });
    const controller = new AccountController(
      new AccountClient({ baseUrl: 'https://api.test', fetchImpl: fetch }),
    );
    await expect(controller.restore()).resolves.toEqual(ACCOUNT);
  });
});

describe('messageFor', () => {
  it('falls back to a generic message for an unknown error', () => {
    expect(messageFor(new Error('boom'))).toBe('Something went wrong. Try again.');
    expect(messageFor(new AccountError('rate_limited'))).toContain('Too many attempts');
  });

  it('renders the timeout message for the account panel', () => {
    const message = describeAccountError(new AccountError('timeout'));
    expect(message).toContain('timed out or was cancelled');
  });
});
