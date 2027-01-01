/**
 * Requests from a same-origin frame (#1717).
 *
 * A frame has its own `fetch` and `XMLHttpRequest`. Only the page's were patched, so a `net` check on
 * a save from an embedded editor missed and `settled` could hold while that save was in flight.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlindSpotKind, DepartedNetField, EventType } from '@reticlehq/core';
import { installBlindSpots } from './blind-spots.js';
import { installFrameNetwork } from './frame-network.js';
import { installAllObservers, runTeardowns } from './install-all.js';
import type { Realm } from '@/dom/realm.js';
import { captureMethod } from '@/patching/capture-method.js';
import type { Emit, Teardown } from './types.js';

type Recorded = { type: EventType; data: Record<string, unknown> };

let events: Recorded[];
const emit: Emit = (type, data) => events.push({ type, data });
const teardowns: Teardown[] = [];
const ofType = (type: EventType): Record<string, unknown>[] =>
  events.filter((e) => type === e.type).map((e) => e.data);
const spotCounts = (kind: BlindSpotKind): unknown[] =>
  ofType(EventType.BLIND_SPOT)
    .filter((d) => kind === d['kind'])
    .map((d) => d['count']);

/** One turn for the mutation callback, the zero timer and the promises of a stubbed request. */
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** jsdom has no `fetch`. A bound function reads as native, which is what a browser frame has. */
function nativeFetch(realm: Realm, answer: () => Promise<Response>): typeof fetch {
  const native = answer.bind(null) as unknown as typeof fetch;
  Object.defineProperty(realm, 'fetch', { configurable: true, writable: true, value: native });
  return native;
}
const ok = (): Promise<Response> => Promise.resolve(new Response('{}', { status: 200 }));
const never = (): Promise<Response> => new Promise(() => undefined);

function addFrame(answer = ok, parent: Document = document): { el: HTMLIFrameElement; win: Realm } {
  const el = parent.createElement('iframe');
  parent.body.appendChild(el);
  const win = el.contentWindow as Realm | null;
  if (null === win) {
    throw new Error('the frame has no window');
  }
  nativeFetch(win, answer);
  return { el, win };
}

beforeEach(() => {
  events = [];
});
afterEach(() => {
  for (const teardown of teardowns.splice(0)) {
    teardown();
  }
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('same-origin frame requests are recorded', () => {
  it('records the fetch of a frame that is present at connect, with the frame URL', async () => {
    const { win } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));

    await win.fetch('/api/save', { method: 'POST' });

    const [pending] = ofType(EventType.NET_PENDING);
    const [request] = ofType(EventType.NET_REQUEST);
    expect(pending).toMatchObject({ method: 'POST', url: '/api/save', frameUrl: 'about:blank' });
    expect(request).toMatchObject({ id: pending?.['id'], status: 200, frameUrl: 'about:blank' });
  });

  it('records the fetch of a frame added after connect', async () => {
    teardowns.push(installFrameNetwork(emit, {}));
    const { win } = addFrame();
    await turn();

    await win.fetch('/api/save', { method: 'POST' });

    expect(ofType(EventType.NET_REQUEST)).toMatchObject([{ url: '/api/save', status: 200 }]);
  });

  it('records the XHR of a frame', async () => {
    const { win } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    const xhr = new win.XMLHttpRequest();
    xhr.open('PUT', 'http://localhost:1/api/save');
    xhr.send();
    xhr.abort();
    await turn();
    expect(ofType(EventType.NET_PENDING)).toMatchObject([
      { method: 'PUT', initiator: 'xhr', frameUrl: 'about:blank' },
    ]);
    expect(ofType(EventType.NET_REQUEST)).toHaveLength(1);
  });

  it('reads the URL and body of the frame own classes, which fail the page `instanceof`', async () => {
    const { win } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    const url = new win.URL('http://localhost/api/save');
    expect(url instanceof URL, 'the test needs a class from another realm').toBe(false);

    await win.fetch(url, { method: 'POST', body: new win.URLSearchParams('a=1') });

    const [request] = ofType(EventType.NET_REQUEST);
    expect(request?.['url']).toBe('http://localhost/api/save');
    expect(request?.['requestShape']).toBeDefined();
  });

  it('records a frame inside a frame, added later', async () => {
    const { win: outer } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    const { win: inner } = addFrame(ok, outer.document);
    await turn();
    await inner.fetch('/api/nested');
    expect(ofType(EventType.NET_REQUEST)).toMatchObject([{ url: '/api/nested' }]);
  });

  it('gives two frames ids that do not collide', async () => {
    const a = addFrame();
    const b = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    await Promise.all([a.win.fetch('/a'), b.win.fetch('/b')]);
    expect(new Set(ofType(EventType.NET_REQUEST).map((d) => d['id'])).size).toBe(2);
  });

  it('redacts a secret in the frame URL', async () => {
    const { win } = addFrame();
    // jsdom cannot navigate a frame without a server, so the scan sees a stand-in window.
    const stand = Object.create(win, {
      location: { value: { href: 'http://localhost/editor?access_token=hunter2' } },
      Object: { value: win.Object },
      length: { value: 0 },
      fetch: { value: captureMethod(win, 'fetch'), writable: true, configurable: true },
      document: { value: win.document },
      addEventListener: { value: () => undefined },
      removeEventListener: { value: () => undefined },
      performance: { value: win.performance },
      navigator: { value: win.navigator },
    }) as Realm;
    vi.stubGlobal('0', stand);
    teardowns.push(installFrameNetwork(emit, {}));
    await stand.fetch('/api/save');
    const frameUrl = String(ofType(EventType.NET_REQUEST)[0]?.['frameUrl']);
    expect(frameUrl).toContain('/editor');
    expect(frameUrl).not.toContain('hunter2');
  });
});

describe('a frame that navigates or goes away', () => {
  it('patches the new window when the frame loads again', async () => {
    const { el } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    // Taking the element out and back gives it a new window, as a navigation does.
    el.remove();
    document.body.appendChild(el);
    const next = el.contentWindow as Realm;
    nativeFetch(next, ok);
    el.dispatchEvent(new Event('load'));

    await next.fetch('/api/second');

    expect(ofType(EventType.NET_REQUEST)).toMatchObject([{ url: '/api/second' }]);
  });

  it('marks a request the unload cancelled as pageUnloaded, and never as answered', async () => {
    let fail: (reason: Error) => void = () => undefined;
    const { el, win } = addFrame(() => new Promise((_, reject) => (fail = reject)));
    teardowns.push(installFrameNetwork(emit, {}));
    const sent = win.fetch('/api/slow', { method: 'POST' }).catch(() => undefined);

    el.remove();
    await turn();
    // Chromium rejects the cancelled fetch. That is not an answer, and must not be a record.
    fail(new Error('Failed to fetch'));
    await sent;

    expect(ofType(EventType.NET_REQUEST)).toEqual([]);
    const [first, marked, ...more] = ofType(EventType.NET_PENDING);
    expect(more).toEqual([]);
    expect(first).not.toHaveProperty(DepartedNetField.PAGE_UNLOADED);
    expect(marked).toEqual({ ...first, [DepartedNetField.PAGE_UNLOADED]: true });
  });

  it('does not mark a request that was answered before the unload', async () => {
    const { el, win } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    await win.fetch('/api/save', { method: 'POST' });
    el.remove();
    await turn();
    expect(ofType(EventType.NET_PENDING)).toHaveLength(1);
    expect(ofType(EventType.NET_REQUEST)).toHaveLength(1);
  });
});

describe('teardown and frames that cannot be patched', () => {
  it('restores the fetch and XHR of each frame', () => {
    const { win } = addFrame();
    const original = captureMethod(win, 'fetch');
    const send = captureMethod(win.XMLHttpRequest.prototype, 'send');
    const stop = installFrameNetwork(emit, {});
    expect(captureMethod(win, 'fetch')).not.toBe(original);
    expect(captureMethod(win.XMLHttpRequest.prototype, 'send')).not.toBe(send);
    stop();
    expect(captureMethod(win, 'fetch')).toBe(original);
    expect(captureMethod(win.XMLHttpRequest.prototype, 'send')).toBe(send);
  });

  it('does not patch a frame added after teardown', async () => {
    installFrameNetwork(emit, {})();
    const { win } = addFrame();
    const original = captureMethod(win, 'fetch');
    await turn();
    expect(captureMethod(win, 'fetch')).toBe(original);
  });

  it('never throws for a cross-origin frame, and still patches the frame after it', async () => {
    addFrame();
    const { win } = addFrame();
    const refuse = (): never => {
      throw new DOMException('Blocked a frame', 'SecurityError');
    };
    vi.stubGlobal('0', new Proxy({}, { get: refuse, has: refuse, set: refuse }));
    const stop = installFrameNetwork(emit, {});
    await win.fetch('/api/save');
    expect(ofType(EventType.NET_REQUEST)).toHaveLength(1);
    expect(stop).not.toThrow();
  });
});

describe('the uninstrumented-frame blind spot', () => {
  it('is not declared for frames that are patched, before or after connect', async () => {
    vi.stubGlobal('fetch', ok);
    addFrame();
    const installed = installAllObservers(emit, { captureBodies: false });
    teardowns.push(() => runTeardowns(emit, installed));
    addFrame();
    // Longer than the sensor's debounce. There is no event to wait for when the count stays zero.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(spotCounts(BlindSpotKind.UNINSTRUMENTED_FRAME)).toEqual([]);
  });

  it('clears when a declared frame gets its patches', async () => {
    const { el, win } = addFrame();
    Reflect.deleteProperty(win, 'fetch');
    teardowns.push(installFrameNetwork(emit, {}), installBlindSpots(emit));
    expect(spotCounts(BlindSpotKind.UNINSTRUMENTED_FRAME)).toEqual([1]);

    nativeFetch(win, never);
    el.dispatchEvent(new Event('load'));

    await vi.waitFor(() => expect(spotCounts(BlindSpotKind.UNINSTRUMENTED_FRAME)).toEqual([1, 0]));
  });
});

describe('a frame that runs its own copy of the SDK', () => {
  it('is recorded by both, and neither blames the app for the other wrapper', async () => {
    const { win } = addFrame();
    teardowns.push(installFrameNetwork(emit, {}));
    vi.resetModules();
    const other = await import('./network.js');
    const own: Recorded[] = [];
    // The frame's own SDK patches the same window, on top of the page's patches.
    teardowns.push(other.patchNetwork(win, (type, data) => own.push({ type, data }), {}));

    await win.fetch('/api/save');

    expect(ofType(EventType.NET_REQUEST)).toHaveLength(1);
    expect(own.filter((e) => EventType.NET_REQUEST === e.type)).toHaveLength(1);
    expect(own.filter((e) => EventType.BLIND_SPOT === e.type)).toEqual([]);
  });
});
