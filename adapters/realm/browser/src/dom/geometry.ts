import { type ElementDescriptor, type ElementGeometry, type ElementQuery } from '@reticlehq/core';
import { isVisible, visibleBounds, visibilityInfoMemo } from './visibility.js';

type Box = ElementGeometry['box'];

/**
 * The most descendant boxes one `textClipped` measurement reads (#1539). The walk reads a
 * computed style per descendant on every poll, so a check on a large container could do
 * thousands of style reads per poll. At this limit the walk stops, and the measurement
 * reports no `textClipped` fact unless a clip was already measured: the engine grades a
 * `textClipped` ask on an unmeasured element inconclusive, never a guessed verdict.
 */
const MAX_DESCENDANT_CLIP_READS = 200;

/**
 * Measure geometry for the described elements (#1539), on when a predicate asserts on it.
 * `overlaps` carries the other element's query when the predicate names one.
 */
export interface GeometryAsk {
  overlaps?: ElementQuery;
}

/** Positive-area intersection: boxes that only touch at an edge do not overlap. */
export function boxesIntersect(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Attach the measured geometry (#1539) to a descriptor. `overlapTarget` is the first visible
 * match of the overlaps query besides the measured element, when the predicate named one;
 * its box rides along with the measurement.
 */
export function attachGeometry(
  base: ElementDescriptor,
  el: Element,
  visMemo: Map<Element, boolean>,
  overlapTarget: Element | undefined,
): ElementDescriptor {
  const measured = measureGeometry(el, visMemo);
  if (overlapTarget !== undefined) {
    const otherRect = overlapTarget.getBoundingClientRect();
    const other = {
      x: otherRect.x,
      y: otherRect.y,
      width: otherRect.width,
      height: otherRect.height,
    };
    measured.overlap = { intersects: boxesIntersect(measured.box, other), box: other };
  }
  return { ...base, geometry: measured };
}

/**
 * Stamp geometry on one described element (#1539). The overlaps target is resolved per
 * element with the measured element excluded: an overlaps query that also matches the
 * measured element would otherwise intersect the box with itself, and `intersects` could
 * never be false.
 */
export function attachElementGeometry(
  base: ElementDescriptor,
  el: Element,
  geometry: GeometryAsk | undefined,
  visMemo: Map<Element, boolean>,
  findCandidates: (query: ElementQuery) => { candidates: Element[] },
): ElementDescriptor {
  if (geometry === undefined) {
    return base;
  }
  const target = resolveOverlapTarget(geometry.overlaps, el, visMemo, findCandidates);
  return attachGeometry(base, el, visMemo, target);
}

/**
 * The overlap target for an overlaps ask: the first visible candidate in document order,
 * excluding the measured element. Candidates arrive hidden or not, and measuring against
 * a hidden twin's box would grade the wrong element. Undefined when the query matched
 * nothing visible besides the measured element, which the engine grades inconclusive
 * rather than as boxes not intersecting (#1539).
 *
 * Takes the finder instead of importing the query module: the query module imports this one,
 * and the indirection keeps that edge one-way.
 */
function resolveOverlapTarget(
  overlaps: ElementQuery | undefined,
  measured: Element,
  visMemo: Map<Element, boolean>,
  findCandidates: (query: ElementQuery) => { candidates: Element[] },
): Element | undefined {
  if (undefined === overlaps) {
    return undefined;
  }
  return findCandidates(overlaps).candidates.find(
    (candidate) => candidate !== measured && isVisible(candidate, visMemo),
  );
}

/**
 * The geometry an element predicate can assert on (#1539), measured in the page.
 *
 * `fullyInViewport` reuses the clipping walk `visibleBounds` already does: the surviving region
 * must be the whole box, and the box must sit inside the window. A partially clipped or
 * partially off-screen element is the responsive-layout failure these checks exist to catch,
 * and `inViewport` (any part showing) cannot tell it from fully on screen.
 *
 * `textClipped` reads the same fact a reader hits: content beyond the client box on an axis
 * whose overflow clips (`hidden` or `clip`), or `text-overflow: ellipsis` beside an overflow
 * that clips on the inline axis. The amounts are pixels of content with nowhere to go. A
 * descendant box that clips and holds text counts as the element's own: a control found by
 * role holds its text in a child more often than in itself.
 *
 * Lives here rather than in `a11y.ts`: that file is at the 1000-line cap, and this is the
 * geometry feature's own module.
 */
function measureGeometry(el: Element, memo?: Map<Element, boolean>): ElementGeometry {
  const view = el.ownerDocument.defaultView;
  const viewport = { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 };
  const rect = el.getBoundingClientRect();
  const box = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  const clipped = visibleBounds(el, visibilityInfoMemo(memo), rect);
  const withinViewport =
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= viewport.width &&
    box.y + box.height <= viewport.height;
  // `visibleBounds` answers undefined when nothing clips the element, null when it is hidden
  // outright, and the surviving region otherwise. Only the first and third shapes can be whole.
  let uncut = false;
  if (clipped === undefined) {
    uncut = true;
  } else if (null !== clipped) {
    uncut =
      clipped.left <= box.x &&
      clipped.top <= box.y &&
      clipped.right >= box.x + box.width &&
      clipped.bottom >= box.y + box.height;
  }
  const fullyInViewport = withinViewport && uncut && box.width > 0 && box.height > 0;

  // `textClipped` measures the element's own box, not always an ancestor that clips:
  // overflow does not apply to an inline box, so a `<span>` inside a truncated `<div>` must be
  // read at the div. The span's own widths are 0 while its text is cut off. A block element
  // is read at its own box only: a short `<li>` inside an `overflow-x: hidden` carousel is
  // not clipped just because the carousel's whole list overflows (#1539).
  const clip = nearestClippingBox(el);
  const own = null === clip ? { x: 0, y: 0 } : clipAmounts(clip.box, clip.style);
  // Descendants count too. A control found by role (a `<button>`) often holds its text in a
  // child box that clips it: the button's own box does not clip, so reading only the button
  // passes a `textClipped: false` check while the text is cut off. Measure every descendant
  // box that clips and holds text, and take the largest amount on each axis (#1539).
  const descendant = descendantClipAmounts(el, view);
  const clippedX = Math.max(own.x, descendant.x);
  const clippedY = Math.max(own.y, descendant.y);
  const geometry: ElementGeometry = {
    box,
    viewport,
    fullyInViewport,
  };
  // A clip the walk measured settles `textClipped` even when the walk stopped at its
  // limit: the amounts can only grow past the limit, never shrink back to no clip. No
  // clip measured and a walk that stopped early settles nothing, so the three fields
  // stay off the descriptor and the engine grades a `textClipped` ask inconclusive
  // instead of reading an unmeasured false (#1539).
  if (descendant.complete || clippedX > 0 || clippedY > 0) {
    geometry.textClipped = clippedX > 0 || clippedY > 0;
    geometry.clippedX = clippedX;
    geometry.clippedY = clippedY;
  }
  return geometry;
}

/**
 * The pixels of content a clipping box cuts off on each axis. `text-overflow: ellipsis` has
 * no effect without an overflow that clips, so it counts as a clip only beside `hidden` or
 * `clip` on the inline axis.
 */
function clipAmounts(box: Element, style: CSSStyleDeclaration): { x: number; y: number } {
  const clipsX =
    'hidden' === style.overflowX ||
    'clip' === style.overflowX ||
    ('ellipsis' === style.textOverflow &&
      ('hidden' === style.overflowX || 'clip' === style.overflowX));
  const clipsY = 'hidden' === style.overflowY || 'clip' === style.overflowY;
  return {
    x: clipsX ? Math.max(0, box.scrollWidth - box.clientWidth) : 0,
    y: clipsY ? Math.max(0, box.scrollHeight - box.clientHeight) : 0,
  };
}

/**
 * The largest clip amounts among the descendant boxes of `el` that clip and hold text.
 *
 * A descendant with no text of its own (an icon wrapper, a layout shell) does not make the
 * element's text clipped, so a box counts only when its text content is not empty. Inline
 * and `display: contents` descendants have no box of their own and are skipped, as in
 * `nearestClippingBox`.
 *
 * The walk reads at most `MAX_DESCENDANT_CLIP_READS` descendants and then stops.
 * `complete` is false when it stopped with descendants left unread, so the caller can
 * tell a measured "no clip" from a walk that never reached the box that clips.
 */
function descendantClipAmounts(
  el: Element,
  view: Window | null,
): { x: number; y: number; complete: boolean } {
  let x = 0;
  let y = 0;
  if (null === view) {
    return { x, y, complete: true };
  }
  let complete = true;
  let read = 0;
  for (const descendant of el.querySelectorAll('*')) {
    if (read >= MAX_DESCENDANT_CLIP_READS) {
      complete = false;
      break;
    }
    read += 1;
    const style = view.getComputedStyle(descendant);
    if ('inline' === style.display || 'contents' === style.display) {
      continue;
    }
    if (!clipsContent(style)) {
      continue;
    }
    if (0 === (descendant.textContent ?? '').trim().length) {
      continue;
    }
    const amounts = clipAmounts(descendant, style);
    x = Math.max(x, amounts.x);
    y = Math.max(y, amounts.y);
  }
  return { x, y, complete };
}

/** Whether a box's own overflow clips its content on either axis (#1539). */
function clipsContent(style: CSSStyleDeclaration): boolean {
  return (
    'hidden' === style.overflowX ||
    'clip' === style.overflowX ||
    'hidden' === style.overflowY ||
    'clip' === style.overflowY ||
    ('ellipsis' === style.textOverflow &&
      ('hidden' === style.overflowX || 'clip' === style.overflowX))
  );
}

/**
 * The box whose widths `textClipped` reads, starting at `el` itself. The walk goes up only
 * through boxes that have no box of their own: overflow does not apply to an inline box, and
 * `display: contents` has no box at all, so a `truncate` span's own widths read 0 while the
 * box around it cuts the text. The first real box on the walk decides. Return it when it
 * clips, and return null when it does not: a block that fits inside a clipping parent is
 * not clipped by that parent, so the walk must not read the parent's overflow as the
 * element's own (#1539). Null means nothing is cut and the amounts stay 0.
 */
function nearestClippingBox(el: Element): { box: Element; style: CSSStyleDeclaration } | null {
  const view = el.ownerDocument.defaultView;
  let current: Element | null = el;
  while (null !== current) {
    const style = null === view ? null : view.getComputedStyle(current);
    const display = style?.display ?? '';
    if (null !== style && 'inline' !== display && 'contents' !== display) {
      return clipsContent(style) ? { box: current, style } : null;
    }
    current = current.parentElement;
  }
  return null;
}
