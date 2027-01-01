/**
 * The network patches, installed in each same-origin frame.
 *
 * A frame has its own `fetch` and `XMLHttpRequest`, so the patches on the page's window never see its
 * requests. An embedded editor saved, and a `net` check on that save missed (#1717).
 *
 * WHEN a frame is patched decides what is seen, so there are three triggers:
 *
 * - A mutation adds a frame. The callback runs before the frame's first navigation commits. Chromium
 *   keeps the window across that navigation, so the frame's first script already meets the patches.
 * - A frame's document unloads (`pagehide`). A navigation makes a new window without the patches. A
 *   zero timer finds it before its scripts run in Chromium.
 * - A frame loads. This is the trigger that every engine gives. Requests that a frame sent before it
 *   are read from its resource timing, as they are for a page that connects late.
 *
 * Frames are found through `window.length`, which does not scan the DOM, so a mutation costs the
 * number of frames and not the size of the page. Cross-origin frames throw on access and stay
 * declared by the blind-spot sensor.
 */
import { DepartedNetField, EventType, FRAME_URL_FIELD } from '@reticlehq/core/page';
import { isFrame, type Realm } from '@/dom/realm.js';
import { nativeClearTimeout, nativeSetTimeout } from '@/timers/native/native-timers.js';
import { FRAME_DEPTH_MAX } from './frames.js';
import { redactUrl } from './net-detail/network-redact.js';
import { patchNetwork, type NetworkOptions } from './network.js';
import { observeSafely, observeValue, type Emit, type Teardown } from './types.js';

/** One patched frame window. */
interface FrameCapture {
  /** Its document at the last scan. The first navigation gives the same window a new one. */
  document: Document;
  /** Mark each request that has no answer: its document unloaded. */
  markUnanswered: () => void;
  unpatch: Teardown;
}

/**
 * Patched frames, by `realmKey`. Module state, because the blind-spot sensor asks about it, and
 * because two copies of the SDK in two windows must not read each other's.
 */
const captures = new Map<unknown, FrameCapture>();
const listeners = new Set<() => void>();

/** The page-wide mark of the copy that patches the frames: same rule as `PAGE_CAPTURE`. */
const FRAME_CAPTURE = Symbol.for('reticle.network.frames');

/**
 * What identifies a frame's window, or undefined for a cross-origin one.
 *
 * Not the window itself: `contentWindow` is a proxy that stays the same object while a navigation
 * replaces the window behind it. Its `Object` is the real window's own.
 */
function realmKey(realm: Realm): unknown {
  return observeValue(() => realm.Object);
}

/** Does this page record the requests of the frame that owns `view`? */
export function isFrameCaptured(view: Window | null): boolean {
  return view !== null && captures.has(realmKey(view as Realm));
}

/** Call `listener` after each change to the set of patched frames. */
export function onFrameCaptureChange(listener: () => void): Teardown {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function idOf(data: Record<string, unknown>): string | undefined {
  const id = data['id'];
  return 'string' === typeof id ? id : undefined;
}

/** `emit` for one frame: adds the frame's URL, and tracks which requests have no answer. */
function frameEmit(emit: Emit, realm: Realm): { emit: Emit; markUnanswered: () => void } {
  const key = realmKey(realm);
  let url = '';
  // Read for each record, because a frame can change its URL without a new document. A record that
  // comes after a navigation keeps the last URL of the document that made the request.
  const frameUrl = (): string => {
    if (realmKey(realm) === key) {
      url = observeValue(() => redactUrl(realm.location.href)) ?? url;
    }
    return url;
  };
  const unanswered = new Map<string, Record<string, unknown>>();
  const closed = new Set<string>();
  return {
    emit: (type, data, ref) => {
      if (EventType.BLIND_SPOT === type) {
        emit(type, data, ref);
        return;
      }
      const id = idOf(data);
      if (EventType.NET_REQUEST === type && id !== undefined && closed.delete(id)) {
        return;
      }
      const sentFrom = id === undefined ? undefined : unanswered.get(id)?.[FRAME_URL_FIELD];
      const record = { ...data, [FRAME_URL_FIELD]: sentFrom ?? frameUrl() };
      if (id !== undefined && EventType.NET_PENDING === type) {
        unanswered.set(id, record);
      } else if (id !== undefined && EventType.NET_REQUEST === type) {
        unanswered.delete(id);
      }
      emit(type, record, ref);
    },
    // The browser cancels the requests of a document that unloads. Left open, one held `settled` open
    // for the rest of the session. The record goes out again as `pageUnloaded`, the same state that
    // a request of the page itself gets (#1944): sent, and its outcome is unknown. The cancel can
    // also reach the patch as a network error. That is not the server's answer, so it is dropped.
    markUnanswered: () => {
      for (const [id, record] of unanswered) {
        closed.add(id);
        emit(EventType.NET_PENDING, { ...record, [DepartedNetField.PAGE_UNLOADED]: true });
      }
      unanswered.clear();
    },
  };
}

/** Patch each same-origin frame now, and each one that appears or navigates later. */
export function installFrameNetwork(emit: Emit, opts: NetworkOptions): Teardown {
  const slots = window as unknown as Record<symbol, unknown>;
  if (undefined !== slots[FRAME_CAPTURE]) {
    return () => undefined;
  }
  slots[FRAME_CAPTURE] = true;
  let frameCount = 0;
  let pending: number | undefined;

  const onLoad = (event: Event): void => {
    if (isFrame(event.target)) {
      scan();
    }
  };
  const onPageHide = (event: Event): void => {
    observeSafely(() => {
      const view = (event.target as Document | null)?.defaultView ?? null;
      captures.get(null === view ? undefined : realmKey(view))?.markUnanswered();
    });
    pending ??= nativeSetTimeout(() => {
      pending = undefined;
      scan();
    }, 0);
  };
  const observer = new MutationObserver(() => scan());
  const watch = (doc: Document): void => {
    // Both calls do nothing when the document is already watched. A nested frame's `load` event
    // reaches its parent document only.
    observer.observe(doc, { childList: true, subtree: true });
    doc.addEventListener('load', onLoad, true);
  };

  const release = (key: unknown, capture: FrameCapture): void => {
    captures.delete(key);
    observeSafely(capture.markUnanswered);
    observeSafely(() => capture.document.removeEventListener('load', onLoad, true));
    // The window can be another origin's by now, and then the read of its `fetch` throws.
    observeSafely(capture.unpatch);
  };

  /** Patch `realm` if it is new. False when it cannot be patched, so that it stays declared. */
  const capture = (realm: Realm, key: unknown): boolean => {
    let current = captures.get(key);
    const isNew = current === undefined;
    if (current === undefined) {
      const records = frameEmit(emit, realm);
      const idPrefix = `f${String(++frameCount)}-`;
      const unpatch = observeValue(() => patchNetwork(realm, records.emit, { ...opts, idPrefix }));
      if (unpatch === undefined) {
        return false;
      }
      current = {
        document: realm.document,
        markUnanswered: records.markUnanswered,
        unpatch: () => {
          realm.removeEventListener('pagehide', onPageHide);
          unpatch();
        },
      };
      captures.set(key, current);
    }
    current.document = realm.document;
    realm.addEventListener('pagehide', onPageHide);
    watch(realm.document);
    return isNew;
  };

  function scan(): void {
    const present = new Set<unknown>();
    let changed = false;
    const walk = (parent: Realm, depth: number): void => {
      for (let i = 0; depth < FRAME_DEPTH_MAX && i < parent.length; i += 1) {
        const realm = parent[i] as Realm;
        const key = realmKey(realm);
        if (key === undefined) {
          continue;
        }
        present.add(key);
        observeSafely(() => {
          changed = capture(realm, key) || changed;
          walk(realm, depth + 1);
        });
      }
    };
    observeSafely(() => walk(window, 0));
    for (const [key, gone] of captures) {
      if (!present.has(key)) {
        release(key, gone);
        changed = true;
      }
    }
    if (changed) {
      for (const listener of listeners) {
        observeSafely(listener);
      }
    }
  }

  watch(document);
  scan();
  return () => {
    delete slots[FRAME_CAPTURE];
    if (pending !== undefined) {
      nativeClearTimeout(pending);
    }
    observer.disconnect();
    document.removeEventListener('load', onLoad, true);
    for (const [key, gone] of captures) {
      release(key, gone);
    }
  };
}
