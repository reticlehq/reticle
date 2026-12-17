import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventType } from '@reticlehq/core';
import { installConsole } from './console.js';
import type { Emit, Teardown } from './types.js';

interface Emitted {
  type: EventType;
  data: Record<string, unknown>;
}

function collect(): { emit: Emit; events: Emitted[] } {
  const events: Emitted[] = [];
  const emit: Emit = (type, data) => {
    events.push({ type, data });
  };
  return { emit, events };
}

describe('installConsole', () => {
  let teardown: Teardown | undefined;

  afterEach(() => {
    teardown?.();
    teardown = undefined;
  });

  it('emits CONSOLE_ERROR and still forwards to the original console', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.error('boom', 42);

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe(EventType.CONSOLE_ERROR);
    expect(events[0]?.data['message']).toBe('boom 42');
  });

  it('captures the stack of an Error argument to console.error', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.error('failed:', new Error('kaboom'));

    expect(events[0]?.type).toBe(EventType.CONSOLE_ERROR);
    expect(typeof events[0]?.data['stack']).toBe('string');
    expect(events[0]?.data['stack']).toContain('kaboom');
  });

  it('does not attach a stack when console.error has no Error argument', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.error('just a string');

    expect(events[0]?.data['stack']).toBeUndefined();
  });

  it('captures console.info and console.debug lean (no stack), excluded from summaries downstream', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    // Reach the methods via globalThis so this test never trips the no-console lint rule.
    const c = globalThis.console;
    c.info('info line', 1);
    c.debug('debug line');

    expect(events).toHaveLength(2);
    expect(events[0]?.type).toBe(EventType.CONSOLE_INFO);
    expect(events[0]?.data['message']).toBe('info line 1');
    expect(events[0]?.data['stack']).toBeUndefined();
    expect(events[1]?.type).toBe(EventType.CONSOLE_DEBUG);
    expect(events[1]?.data['message']).toBe('debug line');
  });

  it('captures a failed console.assert as CONSOLE_ERROR, as DevTools shows it', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.assert(false, 'invariant broke', 7);
    console.assert(undefined);

    // Node's own console.assert delegates to console.warn (a browser's does not), so look only at
    // the error channel this change adds.
    const errors = events.filter((e) => EventType.CONSOLE_ERROR === e.type);
    expect(errors).toHaveLength(2);
    expect(errors[0]?.data['message']).toBe('Assertion failed: invariant broke 7');
    expect(errors[1]?.data['message']).toBe('Assertion failed');
  });

  it('applies the printf-style format string, as DevTools shows the message', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.error('Failed to load %s (%d)', 'x.png', 404.7);
    console.log('%cStyled', 'color: red', 'tail');
    console.log('%o and %f%%', { a: 1 }, '1.5');
    console.assert(false, 'got %s', 'y');

    // Node's console.assert also writes through console.warn; look only at the other channels.
    const messages = events
      .filter((e) => EventType.CONSOLE_WARN !== e.type)
      .map((e) => e.data['message']);
    expect(messages).toEqual([
      'Failed to load x.png (404)',
      'Styled tail',
      '{"a":1} and 1.5%',
      'Assertion failed: got y',
    ]);
  });

  it('leaves a specifier without an argument, and a non-string first argument, as written', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.log('100%', 5);
    console.log('missing %s');
    console.log(42, '%s', 'x');

    expect(events.map((e) => e.data['message'])).toEqual(['100% 5', 'missing %s', '42 %s x']);
  });

  it('prints NaN for a numeric specifier whose argument cannot convert, and still emits', () => {
    // Node's own console throws on these values; the page's console is what DevTools formats.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.error('bad %d', Object.create(null));
    console.error('sym %i', Symbol('s'));
    console.error('thrower %f', {
      valueOf: () => {
        throw new Error('boom');
      },
    });

    expect(events.map((e) => e.data['message'])).toEqual(['bad NaN', 'sym NaN', 'thrower NaN']);
    teardown();
    teardown = undefined;
    quiet.mockRestore();
  });

  it('keeps the stack of a failed console.assert whose detail is an Error', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.assert(false, new Error('kaboom'));

    const errors = events.filter((e) => EventType.CONSOLE_ERROR === e.type);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.data['message']).toBe('Assertion failed: kaboom');
    expect(errors[0]?.data['stack']).toContain('kaboom');
  });

  it('does not throw out of a failed console.assert whose detail is a revoked proxy', () => {
    const { emit } = collect();
    teardown = installConsole(emit);
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();

    expect(() => {
      console.assert(false, 'state', proxy);
    }).not.toThrow();
  });

  it('emits nothing for a console.assert that passes', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    console.assert(true, 'fine');

    expect(events).toHaveLength(0);
  });

  it('still installs, and tears down cleanly, on a console shim without assert', () => {
    const descriptor = Object.getOwnPropertyDescriptor(console, 'assert');
    const beforeLog = console.log;
    Reflect.deleteProperty(console, 'assert');
    try {
      const { emit, events } = collect();
      let t: Teardown | undefined;
      expect(() => {
        t = installConsole(emit);
      }).not.toThrow();
      console.error('still captured');
      expect(events.some((e) => EventType.CONSOLE_ERROR === e.type)).toBe(true);
      window.dispatchEvent(
        new ErrorEvent('error', { message: 'boom', error: new Error('boom'), bubbles: false }),
      );
      expect(events.filter((e) => e.type === EventType.ERROR_UNCAUGHT)).toHaveLength(1);
      t?.();
      expect(console.log).toBe(beforeLog);
      expect(Object.getOwnPropertyDescriptor(console, 'assert')).toBeUndefined();
    } finally {
      if (descriptor) {
        Object.defineProperty(console, 'assert', descriptor);
      }
    }
  });

  it('restores the original console methods (identity) on teardown', () => {
    const beforeLog = console.log;
    const beforeWarn = console.warn;
    const beforeError = console.error;
    const beforeAssert = console.assert;
    const t = installConsole(collect().emit);
    expect(console.error).not.toBe(beforeError);
    t();
    expect(console.log).toBe(beforeLog);
    expect(console.warn).toBe(beforeWarn);
    expect(console.error).toBe(beforeError);
    expect(console.assert).toBe(beforeAssert);
  });
});

/**
 * A failed subresource is an error the browser writes to the console and `console.error` never sees.
 *
 * `<img src=missing.png>`, a 404 stylesheet, a script that will not load — the browser reports each
 * on the console, and none of them goes through a console method. They fire an `error` event on the
 * ELEMENT, and element error events do not bubble, so a listener registered on `window` in the
 * bubble phase never runs. Ours was, so `console absent` came back green on pages visibly full of
 * red — the single most-advertised assertion returning a confident false pass.
 *
 * Capture phase is the whole fix: a capturing `window` listener sees an event that never bubbles.
 */
describe('browser-emitted resource failures reach the console channel', () => {
  let teardown: Teardown | undefined;
  afterEach(() => {
    teardown?.();
    teardown = undefined;
  });

  /** An element `error` event, exactly as the browser dispatches one for a failed subresource. */
  const dispatchResourceError = (tag: string, url: string): void => {
    const el = document.createElement(tag);
    el.setAttribute('src', url);
    document.body.appendChild(el);
    // `bubbles: false` is not a detail — it is the property that made the old listener blind.
    el.dispatchEvent(new Event('error', { bubbles: false, cancelable: false }));
    el.remove();
  };

  it('captures an image that failed to load', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);
    dispatchResourceError('img', 'https://example.test/missing.png');
    const uncaught = events.filter((e) => e.type === EventType.ERROR_UNCAUGHT);
    expect(uncaught, 'a failed subresource must not be invisible').toHaveLength(1);
    expect(String(uncaught[0]?.data['message'])).toContain('missing.png');
  });

  it('names the element so the message is actionable, not just "error"', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);
    dispatchResourceError('script', 'https://example.test/vendor.js');
    const message = String(
      events.find((e) => e.type === EventType.ERROR_UNCAUGHT)?.data['message'],
    );
    expect(message.toLowerCase()).toContain('script');
    expect(message).toContain('vendor.js');
  });

  it('does not double-report a script error that also fires as a real ErrorEvent', () => {
    // A script that LOADS and then throws produces an ErrorEvent with `message` and `error` set. It
    // is already captured on the uncaught path, and must not be counted twice by the resource rule.
    const { emit, events } = collect();
    teardown = installConsole(emit);
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'boom', error: new Error('boom'), bubbles: false }),
    );
    expect(events.filter((e) => e.type === EventType.ERROR_UNCAUGHT)).toHaveLength(1);
  });

  it('stops reporting after teardown', () => {
    const { emit, events } = collect();
    installConsole(emit)();
    dispatchResourceError('img', 'https://example.test/missing.png');
    expect(events.filter((e) => e.type === EventType.ERROR_UNCAUGHT)).toHaveLength(0);
  });
});

/*
 * The limiter is only worth its bytes if the observer actually routes through it. The unit test of
 * the limiter cannot see that wiring; this drives a real window `error` a thousand times (#986).
 */
describe('a repeating uncaught error', () => {
  let teardown: Teardown | undefined;
  afterEach(() => {
    teardown?.();
    teardown = undefined;
  });

  it('is a handful of events, not one per occurrence, and says how often it repeated', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);
    for (let i = 0; i < 1000; i += 1) {
      window.dispatchEvent(
        new ErrorEvent('error', {
          message: 'TypeError: x is undefined',
          filename: 'http://localhost/app.js',
          lineno: 7,
          error: new TypeError('x is undefined'),
        }),
      );
    }
    const uncaught = events.filter((e) => EventType.ERROR_UNCAUGHT === e.type);
    expect(uncaught.length).toBeGreaterThan(0);
    expect(uncaught.length).toBeLessThan(20);
    expect(uncaught.some((e) => 'number' === typeof e.data['repeats'])).toBe(true);
  }, 30_000);
});

describe('CSP violations reach the console channel', () => {
  let teardown: Teardown | undefined;
  afterEach(() => {
    teardown?.();
    teardown = undefined;
  });

  /**
   * `securitypolicyviolation` as the browser dispatches it. Constructed rather than provoked: a
   * real violation needs a CSP header the test environment cannot set, and the shape is what the
   * listener reads.
   */
  const dispatchViolation = (
    violatedDirective: string,
    blockedURI: string,
    disposition: 'enforce' | 'report' = 'enforce',
  ): void => {
    const event = new Event('securitypolicyviolation', { bubbles: true, cancelable: false });
    Object.assign(event, { violatedDirective, blockedURI, disposition });
    document.dispatchEvent(event);
  };

  it('reports a report-only violation as a warning, because nothing was blocked', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    dispatchViolation('script-src', 'https://cdn.example.test/analytics.js', 'report');

    expect(events.filter((e) => e.type === EventType.CONSOLE_ERROR)).toHaveLength(0);
    const warn = events.find((e) => e.type === EventType.CONSOLE_WARN);
    expect(String(warn?.data['message'])).toContain('Report Only');
  });

  it('reports a blocked subresource that no console method ever sees', () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);

    dispatchViolation('script-src', 'https://cdn.example.test/analytics.js');

    const errors = events.filter((e) => e.type === EventType.CONSOLE_ERROR);
    expect(errors, 'DevTools prints this; an absent-console assertion must not pass').toHaveLength(
      1,
    );
    expect(String(errors[0]?.data['message'])).toContain('analytics.js');
    expect(String(errors[0]?.data['message'])).toContain('script-src');
    expect(errors[0]?.data['kind']).toBe('securitypolicyviolation');
    expect(errors[0]?.data['source']).toBe('https://cdn.example.test/analytics.js');
  });

  it('names inline content rather than reporting a blocked empty string', () => {
    // `blockedURI` is '' for inline script/style, which is the common script-src violation. A bare
    // interpolation would read "blocked " and say nothing about what was refused.
    const { emit, events } = collect();
    teardown = installConsole(emit);

    dispatchViolation('script-src', '');

    const error = events.find((e) => e.type === EventType.CONSOLE_ERROR);
    expect(String(error?.data['message'])).toContain('inline content');
    expect(error?.data).not.toHaveProperty('source');
  });

  it('stops reporting after teardown', () => {
    const { emit, events } = collect();
    installConsole(emit)();

    dispatchViolation('img-src', 'https://example.test/pixel.gif');

    expect(events.filter((e) => e.type === EventType.CONSOLE_ERROR)).toHaveLength(0);
  });
});

/**
 * Reported from the field: Reticle reported `NEXT_REDIRECT` as an uncaught error after a Next.js
 * server action that redirects. Next.js's own `unhandledrejection` listener calls `preventDefault()`
 * and navigates, so the browser logs nothing. The observer recorded the rejection before that
 * listener ran, and the agent changed correct code to clear a console error nobody could see.
 */
describe('a promise rejection the page handles', () => {
  let teardown: Teardown | undefined;
  afterEach(() => {
    teardown?.();
    teardown = undefined;
  });

  /** jsdom has no PromiseRejectionEvent: the same event type, cancelable, with a `reason`. */
  function rejection(reason: unknown): Event {
    const event = new Event('unhandledrejection', { cancelable: true });
    Object.defineProperty(event, 'reason', { value: reason });
    return event;
  }
  const afterDispatch = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  const uncaught = (events: Emitted[]): Emitted[] =>
    events.filter((e) => e.type === EventType.ERROR_UNCAUGHT);

  /** Next.js marks its control-flow throws with a `digest`, as `redirect()` and `notFound()` do. */
  function nextError(digest: string): Error {
    return Object.assign(new Error(digest.split(';')[0]), { digest });
  }
  async function handledBy(reason: unknown): Promise<Emitted[]> {
    const { emit, events } = collect();
    teardown = installConsole(emit);
    const handle = (e: Event): void => e.preventDefault();
    window.addEventListener('unhandledrejection', handle);
    window.dispatchEvent(rejection(reason));
    window.removeEventListener('unhandledrejection', handle);
    await afterDispatch();
    return uncaught(events);
  }

  it('reports nothing for a Next.js redirect or not-found the page handled', async () => {
    expect(await handledBy(nextError('NEXT_REDIRECT;replace;/login;307;'))).toEqual([]);
    teardown?.();
    expect(await handledBy(nextError('NEXT_HTTP_ERROR_FALLBACK;404'))).toEqual([]);
    teardown?.();
    expect(await handledBy(nextError('NEXT_NOT_FOUND'))).toEqual([]);
  });

  /**
   * A page or library can cancel EVERY rejection to keep the console clean. Skipping all of them
   * would hide a real failure, and a clean-console check would pass on a broken page: a false green.
   * Only a framework's own control-flow throw is skipped.
   */
  it('still reports a real failure the page cancelled', async () => {
    const reported = await handledBy(new Error('payment failed'));
    expect(reported).toHaveLength(1);
    expect(reported[0]?.data['message']).toBe('payment failed');
  });

  it('still reports a Next.js control-flow throw that nobody handled', async () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);
    window.dispatchEvent(rejection(nextError('NEXT_REDIRECT;push;/;307;')));
    await afterDispatch();
    expect(uncaught(events)).toHaveLength(1);
  });

  it('still reports a rejection nobody handles', async () => {
    const { emit, events } = collect();
    teardown = installConsole(emit);
    window.dispatchEvent(rejection(new Error('boom')));
    await afterDispatch();
    expect(uncaught(events)).toHaveLength(1);
    expect(uncaught(events)[0]?.data['message']).toBe('boom');
    expect(uncaught(events)[0]?.data['kind']).toBe('unhandledrejection');
  });

  it('reports nothing after teardown for a rejection dispatched before it', async () => {
    const { emit, events } = collect();
    const stop = installConsole(emit);
    window.dispatchEvent(rejection(new Error('late')));
    stop();
    await afterDispatch();
    expect(uncaught(events)).toEqual([]);
  });
});
