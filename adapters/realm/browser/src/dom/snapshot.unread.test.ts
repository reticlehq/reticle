import { describe, expect, it, afterEach } from 'vitest';
import { SnapshotMode } from '@reticlehq/core';
import {
  buildSnapshot,
  MAX_UNREAD_BRANCHES,
  MAX_UNREAD_SAMPLE,
  SNAPSHOT_MAX_NODES,
  UNREAD_COUNT_BUDGET,
} from './snapshot.js';
import { installShadowRegistry } from './shadow-registry.js';

/**
 * A truncated snapshot used to say only THAT it was cut, never WHERE. A reader could not re-read the
 * missing part, so "the error is not on the page" was reportable from a tree that stopped before it.
 * The cut now names its own frontier: the refs of the subtrees the walk never entered.
 */
describe('a truncated snapshot names the branches it did not read', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  // `look { action: "page", limit }` passes the cap from the agent. It can only make a read
  // smaller: a limit above the walk's own cap still stops at the cap, and says so.
  it('a cap above the walk cap is the walk cap', () => {
    document.body.innerHTML = Array.from(
      { length: SNAPSHOT_MAX_NODES + 50 },
      (_, i) => `<button>B${String(i)}</button>`,
    ).join('');
    const snap = buildSnapshot({ maxNodes: SNAPSHOT_MAX_NODES * 10 });
    expect(snap.truncated).toBe(true);
    expect(snap.nodes).toBeLessThanOrEqual(SNAPSHOT_MAX_NODES);
  });

  it('omits both fields when nothing was cut', () => {
    document.body.innerHTML = '<button>Save</button>';
    const snap = buildSnapshot();
    expect(snap.truncated).toBe(false);
    expect(snap.unread).toBeUndefined();
    expect(snap.unreadOverflow).toBeUndefined();
  });

  it('names the unread branches, and each one re-reads to the part that was cut', () => {
    document.body.innerHTML = [
      '<div><button>One</button></div>',
      '<div><button>Two</button></div>',
      '<div><button>Three</button></div>',
    ].join('');
    const snap = buildSnapshot({ maxNodes: 1 });
    expect(snap.truncated).toBe(true);
    expect(snap.unread?.length).toBeGreaterThan(0);
    expect(snap.tree).not.toContain('Three');
    const rest = (snap.unread ?? [])
      .map((ref) => buildSnapshot({ scope: ref, includeRoot: true }).tree)
      .join('\n');
    expect(rest).toContain('Three');
  });

  it('a re-read at a branch includes the branch root itself, which the cut walk never emitted', () => {
    document.body.innerHTML = '<button>One</button><button>Two</button>';
    const snap = buildSnapshot({ maxNodes: 1 });
    const ref = (snap.unread ?? [])[0] ?? '';
    expect(buildSnapshot({ scope: ref, includeRoot: true }).tree).toContain('Two');
  });

  it('declares an overflow rather than silently shortening the frontier', () => {
    // No `maxNodes`: the walk's own cap cuts, as on a complete read.
    const wide = Array.from(
      { length: SNAPSHOT_MAX_NODES + MAX_UNREAD_BRANCHES + 5 },
      (_, i) => `<button>b${String(i)}</button>`,
    );
    document.body.innerHTML = wide.join('');
    const snap = buildSnapshot();
    expect(snap.unread?.length).toBe(MAX_UNREAD_BRANCHES);
    expect(snap.unreadOverflow).toBe(true);
  });

  it('declares an overflow when a limit read names only a sample of the frontier', () => {
    const wide = Array.from(
      { length: MAX_UNREAD_SAMPLE + 5 },
      (_, i) => `<button>b${String(i)}</button>`,
    );
    document.body.innerHTML = wide.join('');
    const snap = buildSnapshot({ maxNodes: 1 });
    expect(snap.unread?.length).toBe(MAX_UNREAD_SAMPLE);
    expect(snap.unreadOverflow).toBe(true);
  });

  /*
   * The first version of #2648 cut the frontier to five branches for every read. A complete read
   * (`readCompleteTree`, before reconcile says a value is absent) re-reads every named branch and
   * stops on `unreadOverflow`, so a page cut into 6 to 50 branches could no longer be read in full.
   */
  it('names the whole frontier on a read with no limit, so a page cut into 20 branches completes', () => {
    const head = Array.from(
      { length: SNAPSHOT_MAX_NODES },
      (_, i) => `<button>h${String(i)}</button>`,
    );
    const tail = Array.from(
      { length: 20 },
      (_, i) => `<section><button>Tail${String(i)}</button></section>`,
    );
    document.body.innerHTML = head.join('') + tail.join('');
    const snap = buildSnapshot();
    expect(snap.truncated).toBe(true);
    expect(snap.unreadOverflow).toBeUndefined();
    expect(snap.unread?.length).toBe(20);
    const rest = (snap.unread ?? []).map((ref) => buildSnapshot({ scope: ref, includeRoot: true }));
    expect(rest.every((part) => undefined === part.unread)).toBe(true);
    const text = rest.map((part) => part.tree).join('\n');
    for (let i = 0; i < 20; i += 1) {
      expect(text).toContain(`Tail${String(i)}`);
    }
  });
});

/*
 * The depth cut was the silent one. Past `maxDepth` the walk simply returned: no `truncated`, no
 * `unread`, so a deeply nested form read as a page without it.
 */
describe('a snapshot cut by depth says so, and names where', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('marks the read truncated and names the branch it stopped above', () => {
    document.body.innerHTML =
      '<nav aria-label="outer"><nav aria-label="inner"><button>Deep</button></nav></nav>';
    const snap = buildSnapshot({ maxDepth: 1 });
    expect(snap.tree).not.toContain('Deep');
    expect(snap.truncated).toBe(true);
    const rest = (snap.unread ?? [])
      .map((ref) => buildSnapshot({ scope: ref, includeRoot: true }).tree)
      .join('\n');
    expect(rest).toContain('Deep');
    expect(snap.unreadElements).toBe(1);
  });
});

/*
 * Issue #2648: `look { limit }` capped the snapshot tree, but `unread` still collected up to 50
 * sibling refs and gave no count of the DOM elements left unread.
 */
describe('a capped snapshot keeps unread refs small and counts unread DOM elements (#2648)', () => {
  let stopShadow: (() => void) | undefined;

  afterEach(() => {
    stopShadow?.();
    stopShadow = undefined;
    document.body.innerHTML = '';
  });

  it('caps unread refs to a small sample on a wide sibling list with a small maxNodes', () => {
    const links = Array.from(
      { length: 60 },
      (_, i) => `<a href="/download/file-${String(i)}">File ${String(i)}</a>`,
    );
    document.body.innerHTML = `<div class="example"><h3>File Downloader</h3>${links.join('')}</div>`;
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, maxNodes: 8 });
    expect(snap.nodes).toBe(8);
    expect(snap.truncated).toBe(true);
    expect(snap.unreadOverflow).toBe(true);
    expect(snap.unread?.length).toBe(MAX_UNREAD_SAMPLE);
    expect(snap.unread?.length ?? 0).toBeLessThanOrEqual(8);
    expect(snap.unreadElements).toBe(52);
  });

  it('counts all DOM elements inside unread subtrees across multiple cut levels without double-counting', () => {
    document.body.innerHTML = [
      '<section>',
      '  <button>First</button>',
      '  <div id="inner">',
      '    <button>Second</button>',
      '    <a href="/a"><span>A</span></a>',
      '  </div>',
      '  <div id="trailing"><ul><li>One</li><li>Two</li></ul></div>',
      '</section>',
      '<footer><a href="/help">Help</a></footer>',
    ].join('');
    // maxNodes: 2 reads "First" and "Second", then cuts:
    // - inside #inner: <a><span>A</span></a> (2 elements)
    // - inside <section>: #trailing<ul><li>One</li><li>Two</li></ul> (4 elements)
    // - inside <body>: <footer><a>Help</a></footer> (2 elements)
    // Total unread DOM elements = 2 + 4 + 2 = 8.
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, maxNodes: 2 });
    expect(snap.nodes).toBe(2);
    expect(snap.truncated).toBe(true);
    expect(snap.unread?.length).toBe(3);
    expect(snap.unreadOverflow).toBeUndefined();
    expect(snap.unreadElements).toBe(8);
  });

  it('counts unread elements inside open shadow roots, closed shadow roots, and same-origin iframes', () => {
    stopShadow = installShadowRegistry();
    const first = document.createElement('button');
    first.textContent = 'First';
    document.body.appendChild(first);

    const openHost = document.createElement('div');
    openHost.attachShadow({ mode: 'open' }).innerHTML = '<button>OpenBtn</button>';
    document.body.appendChild(openHost);

    const closedHost = document.createElement('div');
    closedHost.attachShadow({ mode: 'closed' }).innerHTML =
      '<span><button>ClosedBtn</button></span>';
    document.body.appendChild(closedHost);

    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const frameDoc = frame.contentDocument;
    if (null === frameDoc) {
      throw new Error('jsdom gave no frame document');
    }
    frameDoc.body.innerHTML = '<section><button>FrameBtn</button></section>';

    // maxNodes: 1 emits "First", leaving:
    // - openHost (1) + button (1) = 2
    // - closedHost (1) + span (1) + button (1) = 3
    // - frame (1) + section (1) + button (1) = 3
    // Total unread DOM elements = 2 + 3 + 3 = 8.
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, maxNodes: 1 });
    expect(snap.nodes).toBe(1);
    expect(snap.truncated).toBe(true);
    expect(snap.unread?.length).toBe(3);
    expect(snap.unreadElements).toBe(8);
  });

  /** The count walked the whole uncut DOM on every cut read. It now stops at a budget and says so. */
  it('stops counting at the budget and says the count is a lower bound', () => {
    document.body.innerHTML = `<button>First</button><div>${'<span></span>'.repeat(UNREAD_COUNT_BUDGET + 100)}</div>`;
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, maxNodes: 1 });
    expect(snap.unreadElements).toBe(UNREAD_COUNT_BUDGET);
    expect(snap.unreadElementsCapped).toBe(true);
  });

  it('does not mark a count that fits in the budget', () => {
    document.body.innerHTML = '<button>First</button><div><span></span></div>';
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, maxNodes: 1 });
    expect(snap.unreadElements).toBe(2);
    expect(snap.unreadElementsCapped).toBeUndefined();
  });

  it('excludes ignored overlays at branch roots, inside unread subtrees, and on iframe bodies', () => {
    const first = document.createElement('button');
    first.textContent = 'First';
    const box = document.createElement('div');
    box.innerHTML = '<button>Visible</button><div data-agentation><span>Overlay</span></div>';
    const hud = document.createElement('div');
    hud.setAttribute('data-reticle-hud', '');
    hud.innerHTML = '<button>HudBtn</button>';
    const frame = document.createElement('iframe');
    document.body.append(first, box, hud, frame);

    const frameDoc = frame.contentDocument;
    if (null === frameDoc) {
      throw new Error('jsdom gave no frame document');
    }
    frameDoc.body.setAttribute('data-reticle-hud', '');
    frameDoc.body.innerHTML = '<button>IgnoredFrameBtn</button>';

    // maxNodes: 1 emits "First", leaving:
    // - box (1) + button Visible (1) = 2 (data-agentation subtree ignored)
    // - hud: ignored branch root -> not in unread, 0 counted
    // - frame (1): iframe element itself is counted, its ignored body contents are skipped
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, maxNodes: 1 });
    expect(snap.unread?.length).toBe(2);
    expect(snap.unreadElements).toBe(3);
  });
});
