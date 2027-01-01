/**
 * What a person sees wrong at a glance, measured: text cut mid-word, controls on top of each other,
 * text too faint for its background, a lone last word, a split date or id, and a row under a sticky
 * bar. jsdom lays nothing out, so each box is given its size here.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { LayoutDefect, auditLayout } from './layout-audit.js';
import { buildSnapshot } from './snapshot.js';

afterEach(() => {
  document.body.innerHTML = '';
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(document, 'elementFromPoint');
});

const box = (el: Element, left: number, top: number, width: number, height: number): void => {
  el.getBoundingClientRect = () => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });
};
const size = (el: Element, scroll: number, client: number): void => {
  Object.defineProperty(el, 'scrollWidth', { value: scroll });
  Object.defineProperty(el, 'clientWidth', { value: client });
};

describe('the layout audit', () => {
  it('finds text cut off with no ellipsis, and leaves a declared ellipsis alone', () => {
    document.body.innerHTML =
      '<p id="cut" style="overflow-x:hidden">A project name far too long for its card</p>' +
      '<p id="ok" style="overflow-x:hidden;text-overflow:ellipsis">Another long name</p>';
    for (const id of ['cut', 'ok']) {
      const el = document.getElementById(id) as HTMLElement;
      box(el, 0, 0, 100, 20);
      size(el, 240, 100);
    }
    const found = auditLayout();
    expect(found.map((f) => [f.kind, f.what])).toEqual([
      [LayoutDefect.CLIPPED, 'A project name far too long for its card'],
    ]);
    expect(found[0]?.detail).toMatch(/240px of text in a 100px box/);
  });

  it('finds two controls drawn over each other, but not a control inside another', () => {
    document.body.innerHTML =
      '<button id="a">Save</button><button id="b">Delete</button><a id="c" href="/x">Help</a>';
    box(document.getElementById('a') as Element, 0, 0, 80, 30);
    box(document.getElementById('b') as Element, 20, 5, 80, 30);
    box(document.getElementById('c') as Element, 300, 0, 40, 20);
    const overlap = auditLayout().filter((f) => LayoutDefect.OVERLAP === f.kind);
    expect(overlap).toHaveLength(1);
    expect(overlap[0]?.what).toBe('Save');
    expect(overlap[0]?.detail).toMatch(/drawn over "Delete"/);
  });

  it('finds body text under 4.5:1 on its own background, and passes text that clears it', () => {
    document.body.innerHTML =
      '<div style="background-color:rgb(255,255,255)"><span id="faint" style="color:rgb(200,200,200)">Last synced</span><span id="ink" style="color:rgb(20,20,20)">Synced</span></div>';
    for (const id of ['faint', 'ink']) box(document.getElementById(id) as Element, 0, 0, 60, 16);
    const contrast = auditLayout().filter((f) => LayoutDefect.CONTRAST === f.kind);
    expect(contrast.map((f) => f.what)).toEqual(['Last synced']);
    expect(contrast[0]?.detail).toMatch(/under 4\.5:1/);
  });

  it('carries what it measured, and passes over screen-reader-only text in a 1px box', () => {
    document.body.innerHTML =
      '<span id="sr" style="overflow-x:hidden">Skip to content</span><p id="cut" style="overflow-x:hidden">Cut</p>';
    const sr = document.getElementById('sr') as Element;
    box(sr, 0, 0, 1, 1);
    size(sr, 90, 1);
    const cut = document.getElementById('cut') as Element;
    box(cut, 0, 0, 100, 20);
    size(cut, 240, 100);
    expect(auditLayout().map((f) => [f.what, f.value, f.bound])).toEqual([['Cut', 240, 100]]);
  });

  it('passes over a skip link hidden by clip, whatever its padding makes its box', () => {
    document.body.innerHTML =
      '<a id="skip" href="#main" style="overflow-x:hidden;clip:rect(0px, 0px, 0px, 0px)">Skip to content</a>';
    const skip = document.getElementById('skip') as Element;
    box(skip, 0, 0, 25, 17);
    size(skip, 117, 24);
    expect(auditLayout()).toEqual([]);
  });

  it('passes over an overlap nobody sees: where they meet, something else is drawn', () => {
    document.body.innerHTML =
      '<div id="pane" style="overflow:hidden"><button id="node">A node</button></div><button id="chip">Flows</button>';
    const node = document.getElementById('node') as Element;
    const chip = document.getElementById('chip') as Element;
    box(node, 0, 0, 80, 30);
    box(chip, 0, 0, 80, 30);
    const pane = document.getElementById('pane') as Element;
    document.elementFromPoint = () => pane;
    expect(auditLayout()).toEqual([]);
    // The chip drawn everywhere: the node is clipped away entirely, so nothing a person sees overlaps.
    document.elementFromPoint = () => chip;
    expect(auditLayout()).toEqual([]);
    // Each seen somewhere (the chip over the node's middle, the node at its corners): a real overlap.
    document.elementFromPoint = (x, y) => (40 === x && 15 === y ? chip : node);
    expect(auditLayout().map((f) => f.kind)).toEqual([LayoutDefect.OVERLAP]);
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it('rides on a snapshot only when asked', () => {
    document.body.innerHTML = '<button>Go</button>';
    expect(buildSnapshot({ mode: 'interactive' }).audit).toBeUndefined();
    expect(buildSnapshot({ mode: 'interactive', audit: true }).audit).toEqual([]);
  });

  it('finds a heading whose last line is one word at 390 px', () => {
    document.body.innerHTML = '<h1 id="h">Ship the weekly report today</h1>';
    const heading = document.getElementById('h') as HTMLElement;
    box(heading, 0, 0, 390, 64);
    stubWordLines({
      Ship: line(0, 0, 48, 32),
      the: line(52, 0, 36, 32),
      weekly: line(92, 0, 72, 32),
      report: line(168, 0, 70, 32),
      today: line(0, 32, 56, 32),
    });
    const found = auditLayout().filter((f) => LayoutDefect.ORPHAN === f.kind);
    expect(found).toHaveLength(1);
    expect(found[0]?.what).toBe('Ship the weekly report today');
    expect(found[0]?.detail).toMatch(/today/);
  });

  it('leaves a heading whose last line has two words', () => {
    document.body.innerHTML = '<h1 id="h">Ship the weekly report today</h1>';
    const heading = document.getElementById('h') as HTMLElement;
    box(heading, 0, 0, 390, 64);
    stubWordLines({
      Ship: line(0, 0, 48, 32),
      the: line(52, 0, 36, 32),
      weekly: line(92, 0, 72, 32),
      report: line(0, 32, 70, 32),
      today: line(74, 32, 56, 32),
    });
    expect(auditLayout().filter((f) => LayoutDefect.ORPHAN === f.kind)).toEqual([]);
  });

  it('finds a date split over two lines', () => {
    document.body.innerHTML = '<p id="p">Invoice due 2026-11-13</p>';
    const p = document.getElementById('p') as HTMLElement;
    box(p, 0, 0, 120, 40);
    stubTokenLines({
      '2026-11-13': [line(80, 0, 40, 20), line(0, 20, 70, 20)],
    });
    const found = auditLayout().filter((f) => LayoutDefect.SPLIT === f.kind);
    expect(found).toHaveLength(1);
    expect(found[0]?.detail).toMatch(/2026-11-13/);
  });

  it('finds an id split over two lines, and leaves a date that stays on one line', () => {
    document.body.innerHTML =
      '<p id="split">Order INV-10482 shipped</p><p id="ok">Invoice due 2026-11-13</p>';
    const split = document.getElementById('split') as HTMLElement;
    const ok = document.getElementById('ok') as HTMLElement;
    box(split, 0, 0, 90, 40);
    box(ok, 0, 48, 200, 20);
    stubTokenLines({
      'INV-10482': [line(50, 0, 40, 20), line(0, 20, 50, 20)],
      '2026-11-13': [line(80, 48, 90, 20)],
    });
    const found = auditLayout().filter((f) => LayoutDefect.SPLIT === f.kind);
    expect(found.map((f) => f.what)).toEqual(['Order INV-10482 shipped']);
  });

  it('finds a row hidden under a sticky app bar, and leaves a row below the bar', () => {
    document.body.innerHTML =
      '<header id="bar" style="position:sticky;top:0">App</header>' +
      '<div id="hidden">First row</div>' +
      '<div id="clear">Second row</div>';
    const bar = document.getElementById('bar') as HTMLElement;
    const hidden = document.getElementById('hidden') as HTMLElement;
    const clear = document.getElementById('clear') as HTMLElement;
    box(bar, 0, 0, 390, 56);
    box(hidden, 0, 0, 390, 40);
    box(clear, 0, 64, 390, 40);
    document.elementFromPoint = (_x, y) => {
      if (y < 56) {
        return bar;
      }
      if (y < 104) {
        return clear;
      }
      return hidden;
    };
    const found = auditLayout().filter((f) => LayoutDefect.COVERED === f.kind);
    expect(found.map((f) => f.what)).toEqual(['First row']);
    expect(found[0]?.detail).toMatch(/sticky|bar/i);
  });
});

const line = (left: number, top: number, width: number, height: number): DOMRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
  toJSON: () => ({}),
});

const stubWordLines = (words: Record<string, DOMRect>): void => {
  Range.prototype.getClientRects = function getClientRects(this: Range): DOMRectList {
    const rect = words[this.toString()];
    const list = undefined === rect ? [] : [rect];
    return list as unknown as DOMRectList;
  };
};

const stubTokenLines = (tokens: Record<string, DOMRect[]>): void => {
  Range.prototype.getClientRects = function getClientRects(this: Range): DOMRectList {
    const list = tokens[this.toString()] ?? [];
    return list as unknown as DOMRectList;
  };
};
