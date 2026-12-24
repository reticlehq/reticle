// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { refs } from '@/dom/addressing/refs.js';
import { INSPECT_MEDIA_FIELD, MediaStateField, ReticleCommand } from '@reticlehq/core';

/**
 * `inspect` reports a `<video>`/`<audio>` element's playback state (#1260).
 *
 * The states a media element projects through the a11y tree say what it IS, not where playback is:
 * a paused video and one that reached its end look the same, and an agent asked to "continue the
 * video" cannot tell whether to press play. The numbers the DOM already holds — the position, the
 * duration and the ranges a caller can scrub to — are what make the next action decidable.
 *
 * Every other element omits the field, so an ordinary inspect costs no extra bytes.
 */
describe('inspect media state', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  const inspect = (el: Element): Record<string, unknown> => {
    const handler = createCommandRegistry().get(ReticleCommand.INSPECT);
    if (handler === undefined) {
      throw new Error('no inspect command');
    }
    return (handler({ ref: refs.refFor(el) }) ?? {}) as Record<string, unknown>;
  };

  /** jsdom has no media engine; give the element the state a loaded browser would report. */
  const loadMedia = (
    el: HTMLMediaElement,
    state: {
      currentTime: number;
      duration: number;
      paused: boolean;
      seekable: [number, number][];
    },
  ): void => {
    const rangeAt = (i: number): [number, number] => {
      const range = state.seekable[i];
      if (range === undefined) {
        throw new Error(`no seekable range at ${i}`);
      }
      return range;
    };
    Object.defineProperties(el, {
      currentTime: { configurable: true, get: () => state.currentTime },
      duration: { configurable: true, get: () => state.duration },
      paused: { configurable: true, get: () => state.paused },
      seekable: {
        configurable: true,
        get: () => ({
          length: state.seekable.length,
          start: (i: number) => rangeAt(i)[0],
          end: (i: number) => rangeAt(i)[1],
        }),
      },
    });
  };

  it('reports the position, duration, paused flag and seekable ranges of a video', () => {
    const el = document.createElement('video');
    document.body.append(el);
    loadMedia(el, { currentTime: 12.5, duration: 90, paused: true, seekable: [[0, 60]] });

    const out = inspect(el);

    expect(out[INSPECT_MEDIA_FIELD]).toEqual({
      [MediaStateField.CURRENT_TIME]: 12.5,
      [MediaStateField.DURATION]: 90,
      [MediaStateField.PAUSED]: true,
      [MediaStateField.SEEKABLE]: [{ [MediaStateField.START]: 0, [MediaStateField.END]: 60 }],
    });
  });

  it('reports a null duration while the metadata has not loaded', () => {
    const el = document.createElement('audio');
    document.body.append(el);
    loadMedia(el, { currentTime: 0, duration: Number.NaN, paused: false, seekable: [] });

    const media = inspect(el)[INSPECT_MEDIA_FIELD] as Record<string, unknown>;

    expect(media[MediaStateField.DURATION]).toBeNull();
    expect(media[MediaStateField.PAUSED]).toBe(false);
    expect(media[MediaStateField.SEEKABLE]).toEqual([]);
  });

  it('omits the field for an ordinary element', () => {
    const el = document.createElement('button');
    el.textContent = 'Play';
    document.body.append(el);

    expect(inspect(el)[INSPECT_MEDIA_FIELD]).toBeUndefined();
  });
});
