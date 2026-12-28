/**
 * A drag on a control that captures the pointer (#1778).
 *
 * A slider or a draggable card calls `setPointerCapture` on pointerdown and moves from its own
 * `pointermove`. A real browser then sends the rest of the gesture to that control. The drag sent it
 * to the drop target, so the act reported a drag and nothing moved. The expected order here is the
 * one Chromium 159 gives for a real mouse.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nativeFrame } from '@/timers/native/native-timers.js';
import { dragElement } from './actions-dom.js';
import { capturePointer } from './synthetic/pointer-capture.js';

const CAPTURE_METHODS = [
  'setPointerCapture',
  'hasPointerCapture',
  'releasePointerCapture',
] as const;

const EVENTS = ['down', 'move', 'up', 'over', 'out', 'enter', 'leave'].flatMap((kind) => [
  `pointer${kind}`,
  `mouse${kind}`,
]);

function boxed(el: HTMLElement, x: number): HTMLElement {
  el.getBoundingClientRect = () =>
    ({ x, y: 0, left: x, top: 0, right: x + 40, bottom: 40, width: 40, height: 40 }) as DOMRect;
  return el;
}

describe('a drag follows pointer capture', () => {
  let source: HTMLElement;
  let dest: HTMLElement;
  let log: string[];

  const record = (name: string, el: HTMLElement): void => {
    for (const type of [...EVENTS, 'gotpointercapture', 'lostpointercapture']) {
      el.addEventListener(type, (e) => {
        if (e.target === el) {
          log.push(`${name}:${type}`);
        }
      });
    }
  };
  const on = (type: string): string[] => log.filter((entry) => entry.endsWith(`:${type}`));

  beforeEach(() => {
    document.body.innerHTML = '';
    log = [];
    source = boxed(document.createElement('div'), 0);
    dest = boxed(document.createElement('div'), 300);
    document.body.append(source, dest);
    record('source', source);
    record('dest', dest);
  });

  afterEach(() => {
    for (const name of CAPTURE_METHODS) {
      Reflect.deleteProperty(Element.prototype, name);
    }
  });

  it('sends the rest of the gesture to the control, in the order a real mouse gives', async () => {
    source.addEventListener('pointerdown', (e) => {
      source.setPointerCapture(e.pointerId);
    });
    await dragElement(source, dest, undefined);

    const moves = Array.from({ length: 5 }, () => ['source:pointermove', 'source:mousemove']);
    expect(log).toEqual([
      'source:pointerdown',
      'source:mousedown',
      'source:gotpointercapture',
      ...moves.flat(),
      'source:pointerup',
      'source:mouseup',
      'source:lostpointercapture',
      'source:pointerout',
      'source:mouseout',
      'source:pointerleave',
      'source:mouseleave',
      'dest:pointerover',
      'dest:mouseover',
      'dest:pointerenter',
      'dest:mouseenter',
    ]);
  });

  it('moves a control that checks hasPointerCapture, with a drop target and with an offset', async () => {
    let x = 0;
    source.addEventListener('pointerdown', (e) => {
      source.setPointerCapture(e.pointerId);
    });
    source.addEventListener('pointermove', (e) => {
      if (source.hasPointerCapture(e.pointerId)) {
        x = e.clientX;
      }
    });
    await dragElement(source, dest, undefined);
    expect(x).toBe(320);

    await dragElement(source, null, undefined, {}, undefined, { x: 50, y: 0 });
    expect(x).toBe(70);
  });

  it('sends the moves to a parent that captured the pointer', async () => {
    const track = document.createElement('div');
    source.replaceWith(track);
    track.append(source);
    record('track', track);
    track.addEventListener('pointerdown', (e) => {
      track.setPointerCapture(e.pointerId);
    });
    await dragElement(source, dest, undefined);
    expect(new Set(on('pointermove'))).toEqual(new Set(['track:pointermove']));
    expect(on('pointerup')).toEqual(['track:pointerup']);
  });

  it('goes back to the drop target when the control releases the pointer', async () => {
    let moves = 0;
    source.addEventListener('pointerdown', (e) => {
      source.setPointerCapture(e.pointerId);
    });
    source.addEventListener('pointermove', (e) => {
      moves += 1;
      if (2 === moves) {
        source.releasePointerCapture(e.pointerId);
      }
    });
    await dragElement(source, dest, undefined);
    expect(on('pointermove')).toEqual([
      'source:pointermove',
      'source:pointermove',
      'dest:pointermove',
      'dest:pointermove',
      'dest:pointermove',
    ]);
    expect(on('lostpointercapture')).toHaveLength(1);
    expect(on('pointerup')).toEqual(['dest:pointerup']);
  });

  it('goes back to the drop target when the control leaves the page', async () => {
    source.addEventListener('pointerdown', (e) => {
      source.setPointerCapture(e.pointerId);
    });
    source.addEventListener('pointermove', () => {
      source.remove();
    });
    await dragElement(source, dest, undefined);
    expect(on('pointerup')).toEqual(['dest:pointerup']);
  });

  it('sends every move to the drop target when nothing captures the pointer', async () => {
    await dragElement(source, dest, undefined);
    expect(new Set(on('pointermove'))).toEqual(new Set(['dest:pointermove']));
    expect(on('gotpointercapture')).toEqual([]);
  });

  it('puts the page methods back, and leaves other pointers to them', async () => {
    const native: string[] = [];
    const stubs = CAPTURE_METHODS.map((name) => {
      const stub = (id: number): void => {
        native.push(`${name}:${id}`);
      };
      Object.defineProperty(Element.prototype, name, { value: stub, configurable: true });
      return stub;
    });
    source.addEventListener('pointerdown', (e) => {
      source.setPointerCapture(e.pointerId);
      source.setPointerCapture(7);
    });
    await dragElement(source, dest, undefined);
    expect(native).toEqual(['setPointerCapture:7']);
    const now = CAPTURE_METHODS.map((name): unknown => Reflect.get(Element.prototype, name));
    expect(now).toEqual(stubs);
  });

  describe('when two drags overlap, as a retry after a timeout does', () => {
    const native: string[] = [];
    let stubs: unknown[];
    const methods = (): unknown[] =>
      CAPTURE_METHODS.map((name): unknown => Reflect.get(Element.prototype, name));

    beforeEach(() => {
      native.length = 0;
      stubs = CAPTURE_METHODS.map((name) => {
        const stub = (id: number): void => {
          native.push(`${name}:${id}`);
        };
        Object.defineProperty(Element.prototype, name, {
          value: stub,
          configurable: true,
          writable: true,
        });
        return stub;
      });
    });

    it('puts the page methods back when the first drag ends first', async () => {
      let x = 0;
      source.addEventListener('pointerdown', (e) => {
        source.setPointerCapture(e.pointerId);
      });
      source.addEventListener('pointermove', (e) => {
        if (source.hasPointerCapture(e.pointerId)) {
          x = e.clientX;
        }
      });
      const ended: string[] = [];
      const first = dragElement(source, dest, undefined).then(() => ended.push('first'));
      await nativeFrame();
      const by = { x: 50, y: 0 };
      const second = dragElement(source, null, undefined, {}, undefined, by).then(() =>
        ended.push('second'),
      );
      await Promise.all([first, second]);

      expect(ended).toEqual(['first', 'second']);
      expect(methods()).toEqual(stubs);
      // 1 is the real mouse too, so the page must get its own method for it again.
      source.setPointerCapture(1);
      expect(native).toEqual(['setPointerCapture:1']);
      // The first drag's end must not cut the second one short.
      expect(x).toBe(70);
    });

    it('keeps answering for the first drag when the second ends first', () => {
      const quiet = (): void => undefined;
      const first = capturePointer(source, 1, quiet);
      source.setPointerCapture(1);
      const second = capturePointer(dest, 1, quiet);
      dest.setPointerCapture(1);
      expect([first.holder(), second.holder()]).toEqual([source, dest]);

      second.stop();
      expect(source.hasPointerCapture(1)).toBe(true);
      expect(dest.hasPointerCapture(1)).toBe(false);
      first.stop();
      expect(methods()).toEqual(stubs);
      expect(native).toEqual([]);
    });

    it('leaves a method alone that the page replaced during the drag', () => {
      const drag = capturePointer(source, 1, () => undefined);
      const replaced = (): void => undefined;
      Element.prototype.setPointerCapture = replaced;
      drag.stop();
      expect(methods()).toEqual([replaced, ...stubs.slice(1)]);
    });
  });

  it('follows a capture inside an iframe, which has its own Element', async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const inner = frame.contentDocument;
    if (null === inner) {
      throw new Error('jsdom gave the iframe no document');
    }
    const handle = boxed(inner.createElement('div'), 0);
    const lane = boxed(inner.createElement('div'), 300);
    inner.body.append(handle, lane);
    record('handle', handle);
    record('lane', lane);
    handle.addEventListener('pointerdown', (e) => {
      handle.setPointerCapture(e.pointerId);
    });
    await dragElement(handle, lane, undefined);
    expect(on('pointerup')).toEqual(['handle:pointerup']);
  });
});
