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
  const main = frame('https://app.test', null);
  return {
    mainFrame: () => main,
    frames: () => [main, ...children],
    evaluate: () => Promise.resolve({ width: 800, height: 600 }),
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

  it('includes sandboxed frames with opaque origins', async () => {
    const sandboxed = frame('null', { x: 0, y: 700, width: 100, height: 100 });
    expect(await frameCaptureRisks(page(sandboxed))).toEqual([{ index: 1, origin: 'null' }]);
  });
});
