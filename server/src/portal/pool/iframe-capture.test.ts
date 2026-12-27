import { describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import { frameCaptureRisks } from './playwright-launcher.js';

type Box = { x: number; y: number; width: number; height: number };

function frame(origin: string, box: Box | null) {
  const dispose = vi.fn(() => Promise.resolve());
  return {
    evaluate: () => Promise.resolve(origin),
    frameElement: () => Promise.resolve({ boundingBox: () => Promise.resolve(box), dispose }),
    dispose,
  };
}

function page(...children: ReturnType<typeof frame>[]): Page {
  return scrolledPage({ x: 0, y: 0 }, ...children);
}

function scrolledPage(
  scroll: { x: number; y: number },
  ...children: ReturnType<typeof frame>[]
): Page {
  const main = frame('https://app.test', null);
  return {
    mainFrame: () => main,
    frames: () => [main, ...children],
    evaluate: () =>
      Promise.resolve({
        viewport: { width: 800, height: 600 },
        document: { width: 800, height: 1200 },
        scroll,
      }),
  } as unknown as Page;
}

describe('full-page screenshot frame coverage', () => {
  it('identifies only offscreen cross-origin frames, without exposing URL paths', async () => {
    const same = frame('https://app.test', { x: 10, y: 800, width: 200, height: 100 });
    const visible = frame('https://other.test', { x: 10, y: 20, width: 200, height: 100 });
    const offscreen = frame('https://other.test', { x: 10, y: 800, width: 200, height: 100 });
    const hidden = frame('https://hidden.test', null);
    expect(await frameCaptureRisks(page(same, visible, offscreen, hidden))).toEqual([
      { index: 3, origin: 'https://other.test' },
    ]);
    expect(offscreen.dispose).toHaveBeenCalledOnce();
  });

  it('only reports the origin of an offscreen frame', async () => {
    const other = frame('https://user:secret@other.test/path?token=secret', {
      x: 0,
      y: 700,
      width: 100,
      height: 100,
    });
    expect(await frameCaptureRisks(page(other))).toEqual([
      { index: 1, origin: 'https://other.test' },
    ]);
  });

  it('ignores tiny and off-document frames while checking visible portions of clipped frames', async () => {
    const left = frame('https://left.test', { x: -20, y: 800, width: 200, height: 100 });
    const above = frame('https://above.test', { x: 20, y: -20, width: 200, height: 100 });
    const below = frame('https://below.test', { x: 20, y: 1150, width: 200, height: 100 });
    const tiny = frame('https://tiny.test', { x: 20, y: 800, width: 4, height: 100 });
    const recoverable = frame('https://other.test', { x: 20, y: 800, width: 200, height: 100 });
    const outside = frame('https://outside.test', { x: -300, y: 800, width: 200, height: 100 });
    const pastBottom = frame('https://bottom.test', { x: 20, y: 1300, width: 200, height: 100 });

    expect(
      await frameCaptureRisks(page(left, above, below, tiny, recoverable, outside, pastBottom)),
    ).toEqual([
      { index: 1, origin: 'https://left.test' },
      { index: 3, origin: 'https://below.test' },
      { index: 5, origin: 'https://other.test' },
    ]);
  });

  it('includes sandboxed frames with opaque origins', async () => {
    const sandboxed = frame('null', { x: 0, y: 700, width: 100, height: 100 });
    expect(await frameCaptureRisks(page(sandboxed))).toEqual([{ index: 1, origin: 'null' }]);
  });

  it('uses document coordinates when the page has already been scrolled', async () => {
    const aboveViewport = frame('https://other.test', { x: 10, y: -500, width: 200, height: 100 });
    expect(await frameCaptureRisks(scrolledPage({ x: 0, y: 700 }, aboveViewport))).toEqual([
      { index: 1, origin: 'https://other.test' },
    ]);
  });
});
