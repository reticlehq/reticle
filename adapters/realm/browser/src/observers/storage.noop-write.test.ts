/**
 * A rewrite of the same bytes is not a change, and must not reach the buffer.
 *
 * A field app rewrote one UI key thousands of times a minute with byte-identical content. Those
 * no-op writes filled the ring buffer — `held: 2000, dropped: 70482` — and the verdict taken in that
 * window reported `net.total: 0` and "state never changed" while the POST carrying the actual root
 * cause was on the wire. The agent nearly shipped "clicking Accept fires no network request" as a
 * diagnosis. The buffer starvation is the cause; a diff whose `old` equals its `new` is the fuel.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventType } from '@reticlehq/core';
import { installStorage } from './storage.js';

describe('a storage write that changes nothing emits nothing', () => {
  let events: Array<{ type: EventType; data: Record<string, unknown> }>;
  let teardown: () => void;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    events = [];
    teardown = installStorage((type, data) => events.push({ type, data }));
  });
  afterEach(() => {
    teardown();
    localStorage.clear();
    sessionStorage.clear();
  });

  const changes = (): number => events.filter((e) => e.type === EventType.STORAGE_CHANGE).length;

  it('does not emit when the same value is written back', () => {
    localStorage.setItem('ui', '{"panel":"mesh"}');
    expect(changes(), 'the first write is a real change').toBe(1);
    for (let i = 0; i < 500; i += 1) localStorage.setItem('ui', '{"panel":"mesh"}');
    expect(changes(), '500 identical rewrites carry no information and must cost no buffer').toBe(
      1,
    );
  });

  it('still emits when the value actually changes', () => {
    localStorage.setItem('ui', 'a');
    localStorage.setItem('ui', 'a');
    localStorage.setItem('ui', 'b');
    expect(changes()).toBe(2);
    expect(events.at(-1)?.data).toMatchObject({ key: 'ui', old: 'a', new: 'b' });
  });

  it('emits the first write of a key that was absent', () => {
    localStorage.setItem('fresh', '');
    expect(changes(), 'absent is not the empty string').toBe(1);
  });

  it('the app still holds the value it wrote, emitted or not', () => {
    localStorage.setItem('ui', 'x');
    localStorage.setItem('ui', 'x');
    expect(localStorage.getItem('ui')).toBe('x');
  });

  /*
   * Apps pass numbers and booleans to setItem, and the browser stores them as strings. The observer
   * compared and redacted the raw value: `scrubKnownSecrets(1)` threw inside observeSafely, so the
   * write emitted nothing, and `'1' === 1` was false, so a rewrite of the same number was never a no-op.
   */
  const write = (key: string, value: unknown): void => {
    localStorage.setItem(key, value as string);
  };

  it('emits a write of a number or a boolean as its stored string', () => {
    write('count', 1);
    write('flag', true);
    expect(events.map((e) => e.data)).toEqual([
      expect.objectContaining({ key: 'count', new: '1' }),
      expect.objectContaining({ key: 'flag', new: 'true' }),
    ]);
  });

  it('does not emit when the same number is written back', () => {
    write('count', 1);
    write('count', 1);
    write('count', 2);
    expect(changes()).toBe(2);
    expect(events.at(-1)?.data).toMatchObject({ key: 'count', old: '1', new: '2' });
  });

  it('does not emit a removal of a key that was absent', () => {
    localStorage.removeItem('never-set');
    expect(changes(), 'nothing was removed').toBe(0);
  });

  it('still emits a removal of a key that was present', () => {
    localStorage.setItem('cart', '3');
    localStorage.removeItem('cart');
    expect(changes()).toBe(2);
    expect(events.at(-1)?.data).toEqual({ area: 'local', key: 'cart', old: '3' });
  });
});
