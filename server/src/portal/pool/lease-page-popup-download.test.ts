/**
 * A click on a lease that opened a new window or started a download said nothing: the new window
 * was invisible to the agent, and the file landed in a browser temp folder that closed with the
 * lease. The lease now keeps both, in the order they happened, so the act can report them.
 */
import { describe, expect, it } from 'vitest';
import type { PooledDownload, PooledPopup } from './pool-contract.js';
import { forgetHandoffs, handoffSeq, handoffsAfter, watchHandoffs } from './lease-page-error.js';

function page(): {
  page: {
    onPopup: (h: (p: PooledPopup) => void) => void;
    onDownload: (h: (d: PooledDownload) => void) => void;
  };
  popup: (url: string) => void;
  download: (name: string) => void;
} {
  let onPopup: ((p: PooledPopup) => void) | undefined;
  let onDownload: ((d: PooledDownload) => void) | undefined;
  return {
    page: {
      onPopup: (h) => {
        onPopup = h;
      },
      onDownload: (h) => {
        onDownload = h;
      },
    },
    popup: (url) => onPopup?.({ url: () => Promise.resolve(url) }),
    download: (name) =>
      onDownload?.({ suggestedFilename: () => name, saveAs: () => Promise.resolve() }),
  };
}

describe('a new window or a download that a lease opened', () => {
  it('is reported after the mark it happened after, and not before it', async () => {
    forgetHandoffs('lease-pd');
    const p = page();
    watchHandoffs(p.page, 'lease-pd', () => 0);
    p.popup('https://app.example.com/old');
    const mark = handoffSeq('lease-pd');
    p.download('report.csv');
    p.popup('https://accounts.example.org/signin');

    const seen = await handoffsAfter('lease-pd', mark, 0);
    expect(seen.download?.download.suggestedFilename()).toBe('report.csv');
    expect(await seen.popup?.popup.url()).toBe('https://accounts.example.org/signin');
  });

  it('waits a short time for one that the browser reports late', async () => {
    forgetHandoffs('lease-late-pd');
    const p = page();
    watchHandoffs(p.page, 'lease-late-pd', () => 0);
    const mark = handoffSeq('lease-late-pd');
    setTimeout(() => p.download('late.pdf'), 0);
    const seen = await handoffsAfter('lease-late-pd', mark, 2_000);
    expect(seen.download?.download.suggestedFilename()).toBe('late.pdf');
  });

  it('reports nothing for a lease whose page reports nothing', async () => {
    watchHandoffs({}, 'lease-quiet', () => 0);
    expect(await handoffsAfter('lease-quiet', handoffSeq('lease-quiet'), 0)).toEqual({});
  });
});
