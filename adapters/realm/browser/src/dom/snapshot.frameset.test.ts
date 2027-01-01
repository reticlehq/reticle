import { describe, expect, it, afterEach } from 'vitest';
import { buildSnapshot } from './snapshot.js';
import { embeddedRootsUnder } from './query.js';
import { isFrame } from './realm.js';

/**
 * Seen on a held-out task on a frameset page ("Check that the middle frame says MIDDLE"): the page
 * read was empty. A `<frameset>` page holds its text in `<frame>` documents, and only `<iframe>`
 * was taken as a frame, so the snapshot and `query` never read them.
 */
describe('a frameset page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const framed = (text: string): void => {
    const frame = document.createElement('frame');
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (null === doc) {
      throw new Error('jsdom gave no frame document');
    }
    doc.body.innerHTML = `<div id="content">${text}</div>`;
  };

  it('takes a <frame> as a frame', () => {
    expect(isFrame(document.createElement('frame'))).toBe(true);
  });

  it('shows the text of its frames in the snapshot', () => {
    framed('MIDDLE');
    expect(buildSnapshot({ mode: 'full' }).tree).toContain('MIDDLE');
  });

  it('lets query reach the text of its frames', () => {
    framed('MIDDLE');
    const roots = embeddedRootsUnder(document.body);
    expect(roots.some((r) => (r.textContent ?? '').includes('MIDDLE'))).toBe(true);
  });
});
