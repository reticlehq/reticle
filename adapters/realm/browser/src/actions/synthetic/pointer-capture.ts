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
  /** This drag is over. The last one to stop puts the page's own methods back. */
  stop: () => void;
}

interface Drag {
  pointerId: number;
  /** The element that asked for the pointer last, or null. */
  asked: Element | null;
}

interface Patch {
  /** The drags that run now, oldest first. */
  drags: Drag[];
  restore: () => void;
}

/**
 * One patch per realm, shared by the drags that overlap (a retry starts while a drag that timed out
 * still runs). With a patch each, the second would save the first one's methods as the page's own.
 */
const patches = new WeakMap<Element, Patch>();

const answers: Record<
  (typeof CAPTURE_METHODS)[number],
  (drags: Drag[], caller: Element) => unknown
> = {
  setPointerCapture: (drags, caller) => {
    const newest = drags.at(-1);
    if (newest !== undefined) {
      newest.asked = caller;
    }
  },
  hasPointerCapture: (drags, caller) => drags.some((drag) => drag.asked === caller),
  releasePointerCapture: (drags, caller) => {
    for (const drag of drags) {
      if (drag.asked === caller) {
        drag.asked = null;
      }
    }
  },
};

function patchMethods(proto: Element): Patch {
  const drags: Drag[] = [];
  const undo = CAPTURE_METHODS.map((name) => {
    const own = Object.getOwnPropertyDescriptor(proto, name);
    const original: unknown = own?.value;
    const ours = function (this: Element, id: number): unknown {
      const mine = drags.filter((drag) => drag.pointerId === id);
      if (mine.length > 0) {
        return answers[name](mine, this);
      }
      return 'function' === typeof original ? Reflect.apply(original, this, [id]) : undefined;
    };
    Object.defineProperty(proto, name, { configurable: true, writable: true, value: ours });
    return (): void => {
      // The page may have put its own method here during the drag. That one stays.
      if (Object.getOwnPropertyDescriptor(proto, name)?.value !== ours) {
        return;
      }
      if (undefined === own) {
        Reflect.deleteProperty(proto, name);
      } else {
        Object.defineProperty(proto, name, own);
      }
    };
  });
  return {
    drags,
    restore: () => {
      for (const put of undo) {
        put();
      }
    },
  };
}

export function capturePointer(
  el: Element,
  pointerId: number,
  announce: (to: Element, type: string) => void,
): PointerCapture {
  // The element may live in an iframe, whose Element is not this window's.
  const proto = (el.ownerDocument.defaultView ?? globalThis).Element.prototype;
  const patch = patches.get(proto) ?? patchMethods(proto);
  patches.set(proto, patch);
  const drag: Drag = { pointerId, asked: null };
  patch.drags.push(drag);
  let held: Element | null = null;

  return {
    holder: () => {
      if (drag.asked !== null && !drag.asked.isConnected) {
        drag.asked = null;
      }
      if (drag.asked !== held) {
        const lost = held;
        held = drag.asked;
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
      drag.asked = null;
    },
    stop: () => {
      const at = patch.drags.indexOf(drag);
      if (at !== -1) {
        patch.drags.splice(at, 1);
      }
      if (0 === patch.drags.length && patches.get(proto) === patch) {
        patches.delete(proto);
        patch.restore();
      }
    },
  };
}
