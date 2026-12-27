/**
 * Pointer capture for a synthetic drag.
 *
 * `setPointerCapture` works only for a pointer the browser itself holds down. For the pointer of a
 * dispatched event Chromium ignores the call and `hasPointerCapture` stays false, so a slider that
 * captures its pointer never hears the rest of the drag (#1778). While one drag runs, these methods
 * answer for that drag's pointer. Every other pointer id still goes to the page's own methods.
 */

const CAPTURE_METHODS = [
  'setPointerCapture',
  'hasPointerCapture',
  'releasePointerCapture',
] as const;

interface PointerCapture {
  /**
   * The element that holds the pointer now, or null. A change since the last call is announced
   * first with `lostpointercapture` and `gotpointercapture`, as a browser does before an event.
   */
  holder: () => Element | null;
  /** The pointer went up, which ends any capture. */
  release: () => void;
  /** Put the page's own methods back. */
  stop: () => void;
}

export function capturePointer(
  el: Element,
  pointerId: number,
  announce: (to: Element, type: string) => void,
): PointerCapture {
  // The element may live in an iframe, whose Element is not this window's.
  const proto = (el.ownerDocument.defaultView ?? globalThis).Element.prototype;
  const own = CAPTURE_METHODS.map((name) => Object.getOwnPropertyDescriptor(proto, name));
  let asked: Element | null = null;
  let held: Element | null = null;

  const answers: Record<(typeof CAPTURE_METHODS)[number], (caller: Element) => unknown> = {
    setPointerCapture: (caller) => {
      asked = caller;
    },
    hasPointerCapture: (caller) => asked === caller,
    releasePointerCapture: (caller) => {
      if (asked === caller) {
        asked = null;
      }
    },
  };
  CAPTURE_METHODS.forEach((name, i) => {
    const original: unknown = own[i]?.value;
    Object.defineProperty(proto, name, {
      configurable: true,
      writable: true,
      value(this: Element, id: number): unknown {
        if (id === pointerId) {
          return answers[name](this);
        }
        return 'function' === typeof original ? Reflect.apply(original, this, [id]) : undefined;
      },
    });
  });

  return {
    holder: () => {
      if (asked !== null && !asked.isConnected) {
        asked = null;
      }
      if (asked !== held) {
        const lost = held;
        held = asked;
        if (lost !== null) {
          announce(lost, 'lostpointercapture');
        }
        if (held !== null) {
          announce(held, 'gotpointercapture');
        }
      }
      return held;
    },
    release: () => {
      asked = null;
    },
    stop: () => {
      CAPTURE_METHODS.forEach((name, i) => {
        const original = own[i];
        if (original === undefined) {
          Reflect.deleteProperty(proto, name);
        } else {
          Object.defineProperty(proto, name, original);
        }
      });
    },
  };
}
