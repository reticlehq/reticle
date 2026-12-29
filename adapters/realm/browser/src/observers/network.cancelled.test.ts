/**
 * A request the page cancelled itself is a cancellation, not a failure (#2789).
 *
 * A Stop button aborts an in-flight `fetch`. The recorder wrote the same record for that and for a
 * dropped connection (`status: 0`, `ok: false`), so the verdict named an app fault. The record now
 * says `cancelled: true` for an abort the page asked for, and only for that.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventType, NET_CANCELLED_FIELD, ResponseBodyReason, URL_RAW } from '@reticlehq/core';
import { installNetwork } from './network.js';
import type { Teardown } from './types.js';
import { captureMethod } from '@/patching/capture-method.js';
import { requireCapturedMethod } from '@/util/captured-method.js';

const URL_UNDER_TEST = '/api/generate';
const FAILED_TO_FETCH = 'Failed to fetch';

let teardown: Teardown | undefined;
let records: Record<string, unknown>[] = [];
let pending: Record<string, unknown>[] = [];
const nativeFetch = requireCapturedMethod<typeof window.fetch>(window, 'fetch');
const nativeXhr = window.XMLHttpRequest;

function install(options: Parameters<typeof installNetwork>[1] = {}): void {
  teardown = installNetwork((type, data) => {
    if (EventType.NET_PENDING === type) {
      pending.push(data);
    }
    if (EventType.NET_REQUEST === type) {
      records.push(data);
    }
  }, options);
}

/** The browser's fetch: it rejects with the signal's reason when the signal aborts. */
function hangingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let signal = init?.signal;
  if (signal === undefined && input instanceof Request) {
    signal = input.signal;
  }
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason as Error));
  });
}

async function recordOf(request: Promise<Response>): Promise<Record<string, unknown> | undefined> {
  await request.catch(() => undefined);
  return records.at(-1);
}

beforeEach(() => {
  records = [];
  pending = [];
  window.fetch = vi.fn(hangingFetch);
});

afterEach(() => {
  teardown?.();
  teardown = undefined;
  window.fetch = nativeFetch;
  window.XMLHttpRequest = nativeXhr;
});

describe('a fetch the page aborts', () => {
  it('keeps the raw url, so a retry of a redacted endpoint matches it', async () => {
    install();
    const stop = new AbortController();
    const request = window.fetch('/auth/token/refresh-context', {
      method: 'POST',
      signal: stop.signal,
    });
    stop.abort();
    expect(await recordOf(request)).toMatchObject({
      url: '/auth/token/[REDACTED]',
      [URL_RAW]: '/auth/token/refresh-context',
    });
  });

  it('is recorded as cancelled', async () => {
    install();
    const stop = new AbortController();
    const request = window.fetch(URL_UNDER_TEST, { method: 'POST', signal: stop.signal });
    stop.abort();
    expect(await recordOf(request)).toMatchObject({
      method: 'POST',
      status: 0,
      ok: false,
      [NET_CANCELLED_FIELD]: true,
    });
  });

  it('is recorded as cancelled when the app gives its own reason', async () => {
    install();
    const stop = new AbortController();
    const request = window.fetch(URL_UNDER_TEST, { method: 'POST', signal: stop.signal });
    stop.abort('user pressed Stop');
    expect((await recordOf(request))?.[NET_CANCELLED_FIELD]).toBe(true);
  });

  it('uses the signal at send time even if the page reuses the options', async () => {
    install();
    const stop = new AbortController();
    const init = { signal: stop.signal };
    const request = window.fetch(URL_UNDER_TEST, init);
    init.signal = new AbortController().signal;
    stop.abort();
    expect((await recordOf(request))?.[NET_CANCELLED_FIELD]).toBe(true);
  });

  it('records a Stop through AbortSignal.any', async () => {
    install();
    const stop = new AbortController();
    const signal = AbortSignal.any([new AbortController().signal, stop.signal]);
    const request = window.fetch(URL_UNDER_TEST, { signal });
    stop.abort();
    expect((await recordOf(request))?.[NET_CANCELLED_FIELD]).toBe(true);
  });

  it('uses the signal in init when it overrides a Request signal', async () => {
    install();
    const stop = new AbortController();
    const input = new Request('http://localhost/api/generate', { method: 'POST' });
    const request = window.fetch(input, { signal: stop.signal });
    stop.abort();
    expect((await recordOf(request))?.[NET_CANCELLED_FIELD]).toBe(true);
  });

  it('is recorded as cancelled when the signal is on a Request', async () => {
    install();
    const stop = new AbortController();
    const request = window.fetch(
      new Request('http://localhost/api/generate', { method: 'POST', signal: stop.signal }),
    );
    stop.abort();
    expect((await recordOf(request))?.[NET_CANCELLED_FIELD]).toBe(true);
  });
});

describe('a fetch the page did not cancel', () => {
  it.each([200, 500])(
    'keeps a %i response when the page aborts after it arrives',
    async (status) => {
      window.fetch = vi.fn(() => Promise.resolve(new Response(null, { status })));
      install();
      const stop = new AbortController();
      await window.fetch(URL_UNDER_TEST, { signal: stop.signal });
      stop.abort();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ status, ok: 200 === status });
      expect(records[0]).not.toHaveProperty(NET_CANCELLED_FIELD);
    },
  );

  it.each([false, true])(
    'keeps AbortSignal.timeout as a failure (combined: %s)',
    async (combined) => {
      install();
      const timeout = AbortSignal.timeout(0);
      const signal = combined ? AbortSignal.any([new AbortController().signal, timeout]) : timeout;
      const record = await recordOf(window.fetch(URL_UNDER_TEST, { signal }));
      expect(record).toMatchObject({ status: 0, ok: false });
      expect(record).not.toHaveProperty(NET_CANCELLED_FIELD);
    },
  );

  it('is not cancelled when the connection drops', async () => {
    window.fetch = vi.fn(() => Promise.reject(new TypeError(FAILED_TO_FETCH)));
    install();
    const record = await recordOf(
      window.fetch(URL_UNDER_TEST, { method: 'POST', signal: new AbortController().signal }),
    );
    expect(record).toMatchObject({ status: 0, ok: false, error: FAILED_TO_FETCH });
    expect(record).not.toHaveProperty(NET_CANCELLED_FIELD);
  });

  it('is not cancelled when the connection drops before the page aborts', async () => {
    const stop = new AbortController();
    window.fetch = vi.fn(() => {
      const dropped = Promise.reject(new TypeError(FAILED_TO_FETCH));
      stop.abort();
      return dropped;
    });
    install();
    const record = await recordOf(window.fetch(URL_UNDER_TEST, { signal: stop.signal }));
    expect(record).not.toHaveProperty(NET_CANCELLED_FIELD);
  });

  it('is not cancelled when the reason says ETIMEDOUT, as an axios timeout does', async () => {
    install();
    const stop = new AbortController();
    const request = window.fetch(URL_UNDER_TEST, { method: 'POST', signal: stop.signal });
    stop.abort(Object.assign(new Error('timeout of 100ms exceeded'), { code: 'ETIMEDOUT' }));
    const record = await recordOf(request);
    expect(record).toMatchObject({ status: 0, ok: false });
    expect(record).not.toHaveProperty(NET_CANCELLED_FIELD);
  });

  it.each(['name', 'code'])(
    'is still recorded, as a failure, when reading the %s of the reason throws',
    async (field) => {
      install();
      const stop = new AbortController();
      const reason = Object.defineProperty(new Error('stop'), field, {
        get: () => {
          throw new Error('unreadable');
        },
      });
      const request = window.fetch(URL_UNDER_TEST, { method: 'POST', signal: stop.signal });
      stop.abort(reason);
      await expect(request).rejects.toBe(reason);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ status: 0, ok: false });
      expect(records[0]).not.toHaveProperty(NET_CANCELLED_FIELD);
    },
  );

  it('is still recorded when reading the message of the reason throws', async () => {
    install();
    const stop = new AbortController();
    const reason = Object.defineProperty(new Error('stop'), 'message', {
      get: () => {
        throw new Error('unreadable');
      },
    });
    const request = window.fetch(URL_UNDER_TEST, { method: 'POST', signal: stop.signal });
    stop.abort(reason);
    await expect(request).rejects.toBe(reason);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 0, ok: false });
  });

  it('is not cancelled when a timeout signal ends it', async () => {
    install();
    const stop = new AbortController();
    const request = window.fetch(URL_UNDER_TEST, { method: 'POST', signal: stop.signal });
    // What `AbortSignal.timeout(ms)` aborts with, without the wait.
    stop.abort(new DOMException('signal timed out', 'TimeoutError'));
    const record = await recordOf(request);
    expect(record).toMatchObject({ status: 0, ok: false });
    expect(record).not.toHaveProperty(NET_CANCELLED_FIELD);
  });
});

/**
 * An XHR stand-in with the states and the event order of the XHR standard. `abort()` runs its events
 * before it returns, and `open()` forgets the last response.
 */
class FakeXhr extends EventTarget {
  readyState = 0;
  status = 0;
  statusText = '';
  responseText = '';
  responseType = '';
  sent = false;
  open(method: string, _url: string): void {
    if ('' === method) {
      throw new Error('SyntaxError');
    }
    this.sent = false;
    this.step(1, 0);
  }
  send(body?: unknown): void {
    if (1 !== this.readyState || this.sent) {
      throw new Error('InvalidStateError');
    }
    // The browser converts the body first, and that runs the page's code.
    String(body);
    this.sent = true;
  }
  abort(): void {
    if (this.sent) {
      this.end('abort');
    }
    if (4 === this.readyState) {
      this.readyState = 0;
      this.status = 0;
    }
  }
  getResponseHeader(): string | null {
    return null;
  }
  step(readyState: number, status: number): void {
    this.readyState = readyState;
    this.status = status;
    this.dispatchEvent(new Event('readystatechange'));
  }
  /** `abort` with no call to `abort()` is what `window.stop()` does. */
  end(event: string, status = 0): void {
    this.sent = false;
    this.step(4, status);
    this.dispatchEvent(new Event(event));
    this.dispatchEvent(new Event('loadend'));
  }
}

describe('an XHR', () => {
  const native = {
    send: captureMethod(FakeXhr.prototype, 'send'),
    abort: captureMethod(FakeXhr.prototype, 'abort'),
  };
  // The outer `afterEach` runs later, but a teardown leaves a method that is no longer Reticle's.
  afterEach(() => Object.assign(FakeXhr.prototype, native));

  const FIRST = '/api/first';
  const RETRY = '/api/retry';

  function create(): FakeXhr {
    window.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
    install();
    return new window.XMLHttpRequest() as unknown as FakeXhr;
  }

  function start(xhr: FakeXhr, url: string): void {
    xhr.open('POST', url);
    xhr.send();
  }

  /** Every record belongs to one send: the id its pending record has, with its own URL and result. */
  function expectRecords(...expected: [url: string, status: number, cancelled: boolean][]): void {
    expect(pending.map((sent) => sent['url'])).toEqual(expected.map(([url]) => url));
    expect(
      records.map((r) => [r['id'], r['url'], r['status'], true === r[NET_CANCELLED_FIELD]]),
    ).toEqual(
      expected.map(([url, status, cancelled], i) => [pending[i]?.['id'], url, status, cancelled]),
    );
  }

  it('is recorded as cancelled when the page aborts it', () => {
    const xhr = create();
    start(xhr, FIRST);
    xhr.abort();
    expectRecords([FIRST, 0, true]);
    expect(records[0]).toMatchObject({ ok: false });
  });

  it.each([
    ['error', 0],
    ['timeout', 0],
    ['abort', 0],
    ['load', 500],
  ])('is not cancelled on %s with no call to abort()', (event, status) => {
    const xhr = create();
    start(xhr, FIRST);
    xhr.end(event, status);
    expectRecords([FIRST, status, false]);
  });

  it.each([
    [2, 500],
    [3, 500],
    [2, 404],
    [3, 404],
    [3, 200],
  ])('keeps the status when the page aborts in state %i of a %i', (state, status) => {
    const xhr = create();
    xhr.addEventListener('readystatechange', () => {
      if (state === xhr.readyState) {
        xhr.abort();
      }
    });
    start(xhr, FIRST);
    for (let next = 2; next <= state; next += 1) {
      xhr.step(next, status);
    }
    expectRecords([FIRST, status, false]);
    expect(records[0]).toMatchObject({ ok: 200 === status });
  });

  it('gives no part of a body as the body when the page aborts during it', () => {
    window.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
    install({ captureBodies: true });
    const xhr = new window.XMLHttpRequest() as unknown as FakeXhr;
    xhr.getResponseHeader = () => 'application/json';
    start(xhr, FIRST);
    xhr.responseText = '{"half":';
    xhr.step(3, 500);
    xhr.abort();
    expect(records[0]).toMatchObject({ responseBodyReason: ResponseBodyReason.UNREADABLE });
    expect(records[0]).not.toHaveProperty('responseBody');
  });

  it.each(['error', 'timeout'])(
    'stays a failure when the page aborts in its %s handler',
    (event) => {
      const xhr = create();
      xhr.addEventListener(event, () => xhr.abort());
      start(xhr, FIRST);
      xhr.end(event);
      expectRecords([FIRST, 0, false]);
    },
  );

  it('is recorded once when the page aborts it after it is done', () => {
    const xhr = create();
    start(xhr, FIRST);
    xhr.end('load', 500);
    xhr.abort();
    expectRecords([FIRST, 500, false]);
  });

  it('is not recorded when the page aborts it before send', () => {
    const xhr = create();
    xhr.abort();
    xhr.open('POST', FIRST);
    xhr.abort();
    expectRecords();
    xhr.send();
    xhr.end('load', 200);
    expectRecords([FIRST, 200, false]);
  });

  describe.each(['before', 'after'])('with a handler added %s send', (when) => {
    /** Sends FIRST on an XHR whose `event` handler runs `react` one time. */
    function startWith(event: string, react: (xhr: FakeXhr) => void): FakeXhr {
      const xhr = create();
      const listen = (): void => xhr.addEventListener(event, () => react(xhr), { once: true });
      if ('before' === when) {
        listen();
      }
      start(xhr, FIRST);
      if ('after' === when) {
        listen();
      }
      return xhr;
    }

    it.each([
      ['error', 0],
      ['load', 500],
      ['load', 200],
    ])('keeps both sends apart when abort sends again and gets %s %i', (event, status) => {
      const xhr = startWith('abort', (it) => start(it, RETRY));
      xhr.abort();
      xhr.end(event, status);
      expectRecords([FIRST, 0, true], [RETRY, status, false]);
    });

    it('records both sends when the page also aborts the second', () => {
      const xhr = startWith('abort', (it) => start(it, RETRY));
      xhr.abort();
      xhr.abort();
      expectRecords([FIRST, 0, true], [RETRY, 0, true]);
    });

    it('records nothing for a URL that abort only opens', () => {
      const xhr = startWith('abort', (it) => it.open('POST', RETRY));
      xhr.abort();
      expectRecords([FIRST, 0, true]);
    });

    it('does not mark a dropped retry when loadend hides the cancellation', () => {
      const xhr = create();
      const hide = (): void =>
        xhr.addEventListener('loadend', (end) => end.stopImmediatePropagation(), { once: true });
      if ('before' === when) {
        hide();
      }
      start(xhr, FIRST);
      if ('after' === when) {
        hide();
      }
      xhr.abort();
      start(xhr, RETRY);
      xhr.end('error');
      expectRecords([FIRST, 0, true], [RETRY, 0, false]);
    });

    it.each(['load', 'loadend'])('keeps both sends apart when %s sends again', (event) => {
      const xhr = startWith(event, (it) => start(it, RETRY));
      xhr.end('load', 500);
      xhr.end('load', 200);
      expectRecords([FIRST, 500, false], [RETRY, 200, false]);
    });
  });

  it('records a synchronous send from an abort handler', () => {
    const xhr = create();
    xhr.addEventListener(
      'abort',
      () => {
        start(xhr, RETRY);
        // A synchronous request ends before `send` returns, so inside the first `abort()`.
        xhr.end('load', 200);
      },
      { once: true },
    );
    start(xhr, FIRST);
    xhr.abort();
    expectRecords([FIRST, 0, true], [RETRY, 200, false]);
  });

  it('records a synchronous send that throws, and the page gets the error', () => {
    const xhr = create();
    const dropped = new Error('NetworkError');
    teardown?.();
    FakeXhr.prototype.send = function (this: FakeXhr): void {
      this.readyState = 4;
      throw dropped;
    };
    install();
    expect(() => start(xhr, FIRST)).toThrow(dropped);
    xhr.abort();
    expectRecords([FIRST, 0, false]);
  });

  it('gives the page the same events, result and error as the native abort', () => {
    const thrown = new Error('native abort');
    const throwing = function (this: FakeXhr): void {
      native.abort.call(this);
      throw thrown;
    };
    const run = (observed: boolean): unknown[] => {
      window.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
      FakeXhr.prototype.abort = throwing;
      const undo = observed
        ? installNetwork((type) => {
            if (EventType.NET_REQUEST === type) {
              throw new Error('observer');
            }
          })
        : undefined;
      const xhr = new FakeXhr();
      const seen: unknown[] = [];
      for (const event of ['readystatechange', 'abort', 'loadend']) {
        xhr.addEventListener(event, () => seen.push([event, xhr.readyState, xhr.status]));
      }
      start(xhr, FIRST);
      try {
        xhr.abort();
      } catch (error) {
        seen.push(error);
      }
      seen.push(xhr.readyState);
      undo?.();
      expect(captureMethod(FakeXhr.prototype, 'abort')).toBe(throwing);
      return seen;
    };
    expect(run(true)).toEqual(run(false));
  });

  describe('when abort() does not end a request', () => {
    const FAILED_BODY = new Error('invalid body');
    const badBody = {
      toString: (): string => {
        throw FAILED_BODY;
      },
    } as unknown as string;

    /** Send with a body that the browser cannot convert: the call throws and no request starts. */
    function startInvalid(xhr: FakeXhr): void {
      xhr.open('POST', FIRST);
      expect(() => xhr.send(badBody)).toThrow(FAILED_BODY);
    }

    it.each([2, 3])('keeps a 500 the page read in state %i before it opened again', (state) => {
      const xhr = create();
      start(xhr, FIRST);
      xhr.step(state, 500);
      xhr.open('GET', RETRY);
      xhr.abort();
      expectRecords([FIRST, 500, false]);
    });

    it('records no result for a request that open() replaced before any response', () => {
      const xhr = create();
      start(xhr, FIRST);
      xhr.open('GET', RETRY);
      xhr.abort();
      expect(pending).toHaveLength(1);
      expect(records).toEqual([]);
      xhr.send();
      xhr.end('load', 200);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ id: pending[1]?.['id'], url: RETRY, status: 200 });
    });

    it('keeps the request in flight when open() is invalid', () => {
      const xhr = create();
      start(xhr, FIRST);
      xhr.step(3, 500);
      expect(() => xhr.open('', RETRY)).toThrow('SyntaxError');
      xhr.end('load', 500);
      expectRecords([FIRST, 500, false]);
    });

    it('records nothing when send() throws on its body and the page then aborts', () => {
      const xhr = create();
      startInvalid(xhr);
      xhr.abort();
      expect(records).toEqual([]);
    });

    it('records the second send of one open when the first throws on its body', () => {
      const xhr = create();
      startInvalid(xhr);
      xhr.abort();
      xhr.send('ok');
      xhr.end('load', 500);
      expectRecords([FIRST, 500, false]);
      // The request is over: a send with no open() is not one more request.
      expect(() => xhr.send()).toThrow('InvalidStateError');
      expect(records).toHaveLength(1);
    });
  });

  it('is recorded once when an abort handler aborts again', () => {
    const xhr = create();
    xhr.addEventListener('abort', () => xhr.abort());
    start(xhr, FIRST);
    xhr.abort();
    expectRecords([FIRST, 0, true]);
  });

  describe('with an abort the page wrapped first', () => {
    type Wrapper = (this: FakeXhr, ...args: unknown[]) => unknown;
    function createWith(wrapper: Wrapper): FakeXhr {
      (FakeXhr.prototype as { abort: Wrapper }).abort = wrapper;
      return create();
    }
    const abortWith = (xhr: FakeXhr, ...args: unknown[]): unknown =>
      (xhr as unknown as { abort: (...args: unknown[]) => unknown }).abort(...args);

    it('gives it the object and every argument, and gives the page its result', () => {
      const calls: unknown[] = [];
      const xhr = createWith(function (...args) {
        calls.push(this, ...args);
        native.abort.call(this);
        return 42;
      });
      start(xhr, FIRST);
      expect(abortWith(xhr, 'hook', 7)).toBe(42);
      expect(calls).toEqual([xhr, 'hook', 7]);
      expectRecords([FIRST, 0, true]);
    });

    it.each([
      ['load', 200],
      ['load', 500],
      ['error', 0],
      ['abort', 0],
    ])('records the real end when it declines, then %s %i', (event, status) => {
      const xhr = createWith((reason) => ('decline' === reason ? 'declined' : undefined));
      start(xhr, FIRST);
      expect(abortWith(xhr, 'decline')).toBe('declined');
      expect(records).toEqual([]);
      xhr.end(event, status);
      expectRecords([FIRST, status, false]);
    });

    it('records the real end when it throws before it aborts', () => {
      const declined = new Error('declined');
      const xhr = createWith(() => {
        throw declined;
      });
      start(xhr, FIRST);
      expect(() => xhr.abort()).toThrow(declined);
      expect(records).toEqual([]);
      xhr.end('load', 500);
      expectRecords([FIRST, 500, false]);
    });
  });

  describe('with a read-only abort', () => {
    const lock = (writable: boolean): object =>
      Object.defineProperty(FakeXhr.prototype, 'abort', { writable });
    const patchable = (): unknown[] => [
      captureMethod(window, 'fetch'),
      captureMethod(FakeXhr.prototype, 'open'),
      captureMethod(FakeXhr.prototype, 'send'),
    ];
    afterEach(() => lock(true));

    it.each(['before', 'after'])('skips an abort accessor added %s install', async (when) => {
      const before = patchable();
      const get = vi.fn(() => {
        throw new Error('abort requires an instance');
      });
      const set = vi.fn();
      const addAccessor = (): object =>
        Object.defineProperty(FakeXhr.prototype, 'abort', { get, set });
      if ('before' === when) {
        addAccessor();
      }
      const xhr = create();
      if ('after' === when) {
        addAccessor();
      }
      start(xhr, FIRST);
      native.abort.call(xhr);
      expectRecords([FIRST, 0, false]);
      const stop = new AbortController();
      const request = window.fetch(URL_UNDER_TEST, { signal: stop.signal });
      stop.abort();
      expect((await recordOf(request))?.[NET_CANCELLED_FIELD]).toBe(true);
      teardown?.();
      expect(patchable()).toEqual(before);
      expect(get).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
    });

    it('installs, records the abort as a failure, and restores the rest', () => {
      const before = patchable();
      lock(false);
      const xhr = create();
      start(xhr, FIRST);
      xhr.abort();
      expectRecords([FIRST, 0, false]);
      expect(() => teardown?.()).not.toThrow();
      expect(patchable()).toEqual(before);
      expect(captureMethod(FakeXhr.prototype, 'abort')).toBe(native.abort);
    });

    it('restores the rest when the page locks it after the install', () => {
      const before = patchable();
      create();
      lock(false);
      expect(() => teardown?.()).not.toThrow();
      expect(patchable()).toEqual(before);
    });
  });

  it('leaves an abort the app wrapped later in place on teardown', () => {
    create();
    const theirs = (): void => undefined;
    FakeXhr.prototype.abort = theirs;
    teardown?.();
    expect(captureMethod(FakeXhr.prototype, 'abort')).toBe(theirs);
  });
});
