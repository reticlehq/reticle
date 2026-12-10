import { ElementState, SnapshotMode } from '@reticlehq/core/page';
import { capturedRootOf } from './shadow-registry.js';
import { isElement, isFrame } from './realm.js';
import { getAccessibleName, getRole, getStates, getValue } from './a11y.js';
import { isVisible } from './visibility.js';
import { refs } from './addressing/refs.js';
import { readTestId } from './addressing/testid-attr.js';
import { identifyComponent } from '@/registry/stores/adapters.js';
import { auditLayout, type LayoutFinding } from './layout-audit.js';
import { readCharts, type ChartReading } from './chart-geometry.js';
import { pageRoute } from '@/security/page-location.js';
import { pageLang } from '@/registry/declared-platform.js';
import { ignoreSelector, isIgnored, isReticleOverlay } from './dom-ignore.js';

export const INTERACTIVE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'menuitem',
  'option',
]);

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link']);

/** Roles whose whole purpose is announcing a change; both imply an implicit aria-live. */
const ANNOUNCE_ROLES = new Set(['alert', 'status']);

/**
 * Is this element the app SAYING something changed?
 *
 * INTERACTIVE mode keeps only actionable elements, which silently drops the one node that explains
 * why an action did nothing — the error the app just rendered. An agent told to prefer the cheaper
 * mode was structurally blind to the failure it had caused: the click reports settled with a DOM
 * mutation, and the lean snapshot shows the same controls as before. Live regions exist precisely
 * to announce state changes to a consumer that cannot see the screen, which is exactly the agent,
 * so they are the principled exception — and a bounded one, since a page has very few.
 */
function announces(el: Element, role: string): boolean {
  if (ANNOUNCE_ROLES.has(role)) {
    return true;
  }
  const live = el.getAttribute('aria-live');
  return live !== null && 'off' !== live;
}

/** Cap on inlined text content so a verbose node can't blow up the snapshot. */
const TEXT_MAX = 80;

/**
 * An element's text as a reader sees it: its own text nodes and, in reading order, the text of the
 * inline elements inside it (`<code>`, `<strong>`, a link). Block children are walked as their own
 * lines, so their text is not repeated here. Collapsed + truncated.
 *
 * Inline children used to be left out, so "On your own computer, `reticle connect` creates a key."
 * read "On your own computer, creates a key." — a sentence the page never showed. A link's text is
 * kept only beside text of the element's own: `<li><a>Home</a></li>` would otherwise say Home twice.
 * This is what makes a silent removal of non-interactive content (e.g. a KPI card) visible: the
 * accessibility role tree alone omits generic containers' text.
 */
function directText(el: Element): string {
  const parts = readingParts(el);
  const collapsed = (parts.own ? parts.text : '').replace(/\s+/g, ' ').trim();
  return collapsed.length > TEXT_MAX ? `${collapsed.slice(0, TEXT_MAX)}…` : collapsed;
}

/** Case and spacing folded, to tell whether an element's text only repeats its name. */
const foldText = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** The element's own text, or '' when it says nothing the accessible name does not already say. */
function textBesideName(own: string, name: string): string {
  return 0 < name.length && foldText(own) === foldText(name) ? '' : own;
}

function readingParts(el: Element): { text: string; own: boolean } {
  let text = '';
  let own = false;
  for (const node of el.childNodes) {
    if (3 === node.nodeType /* Node.TEXT_NODE */) {
      text += node.textContent ?? '';
      own ||= 0 < (node.textContent ?? '').trim().length;
    } else if (isElement(node) && foldsIntoParent(node)) {
      const inner = readingParts(node);
      text += inner.text;
      own ||= inner.own;
    } else if (isElement(node) && isInlineIn(node) && INTERACTIVE.has(getRole(node))) {
      text += getAccessibleName(node);
    }
  }
  return { text, own };
}

/** Laid out inside its parent's line of text, rather than as a box of its own. */
function isInlineIn(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  const parent = el.parentElement;
  if (null === view || null === parent) {
    return false;
  }
  const around = view.getComputedStyle(parent).display;
  if (around.includes('flex') || around.includes('grid')) {
    return false;
  }
  return 'inline' === view.getComputedStyle(el).display;
}

/** Inline text with nothing to drive or name: read as part of its parent's sentence, not a line. */
function foldsIntoParent(el: Element): boolean {
  if (skipEarly(el) || !isInlineIn(el)) {
    return false;
  }
  const role = getRole(el);
  return !INTERACTIVE.has(role) && !announces(el, role) && 0 === getAccessibleName(el).length;
}

interface SnapshotStatus {
  route: string;
  title: string;
  /** The page language (`<html lang>`), OMITTED when the page sets none. Replay compares it (#2278). */
  lang?: string;
  /** Open dialogs, OMITTED when there are none — absence means "no dialog is up". */
  visibleDialogs?: string[];
  /**
   * Present ONLY when a whole-page snapshot came back near-empty because an open overlay
   * aria-hidden the rest of the page (#397). Absence means the page is not hidden behind an overlay.
   */
  overlayHidingPage?: string;
}

interface SnapshotResult {
  tree: string;
  status: SnapshotStatus;
  nodes: number;
  truncated: boolean;
  /**
   * True when a `scope` was given but resolved to nothing. The snapshot then covers NOTHING rather
   * than silently falling back to the whole page — an agent snapshotting "the modal" after it closed
   * must not receive the entire page as if it were the modal.
   */
  scopeMissing?: boolean;
  /** Visible layout defects under the scope, when `audit` asked for them. */
  audit?: LayoutFinding[];
  /** Each SVG chart's plotted shapes as relative geometry, when `charts` asked for them. */
  charts?: ChartReading[];
  /**
   * How many MEANINGFUL nodes the lean walk passed over, present only in a lean mode and only when
   * non-zero. This is what stops an empty `interactive` tree reading as an empty page — the mode is
   * a role filter, and a production app whose controls carry no roles yields nothing while being
   * full of things to drive. It shipped untyped: the value was spread into the result and every
   * consumer had to reach for it without a type, including the tool that builds the note from it.
   */
  leanSkipped?: number;
  /**
   * How many subtrees the walk refused to enter because their ROOT was hidden — `aria-hidden`,
   * the `hidden` attribute, or `display: none` — present only when non-zero. Counts subtree roots
   * rather than elements, because a hidden root is never descended into and the elements beneath it
   * are therefore never seen to be counted.
   *
   * The same argument as `leanSkipped`, for the cause `leanSkipped` cannot speak to. That one is
   * lean-only by construction, so a `full` snapshot that comes back empty carries no explanation at
   * all: `{ tree: "", nodes: 0 }` on a page holding dozens of buttons, which reads as "the app
   * broke" when what happened is that everything on it computed hidden (#672).
   *
   * It is deliberately a count of what was SKIPPED rather than a diagnosis of why the page is
   * hidden. The walk knows the first fact for certain and cannot know the second, and a number that
   * is certainly true is what turns "" from a claim about the app into a pointer at the read.
   */
  hiddenSkipped?: number;
  /**
   * How many elements exist under the scope at all, present ONLY when the walk produced no nodes.
   *
   * The third cause of an empty tree, and the one no count of the WALK can reach: a walk that
   * visited nothing has nothing to report. When the source-mapping stamp crashes a
   * react-three-fiber app, React unmounts everything, the page goes white, and `{ tree: "",
   * nodes: 0 }` is indistinguishable from a page that has not rendered yet.
   *
   * Counted off the DOM instead, which settles it outright: a handful of elements is a mount
   * container with nothing in it, and dozens is a page whose elements were all skipped (see
   * `hiddenSkipped`). Deliberately a number rather than a verdict, for the reason `hiddenSkipped`
   * gives — the walk knows this for certain and cannot know why the app unmounted.
   */
  domElements?: number;
  /**
   * Refs of the subtree roots the walk never entered, present ONLY when `truncated`. This is the
   * cut's own frontier: re-snapshot each with `{ scope: ref, includeRoot: true }` and the union is
   * the whole tree. Without it `truncated` says only THAT the read stopped, never WHERE, so nobody
   * could finish it — and a reader who does not finish it must not conclude anything is ABSENT.
   */
  unread?: string[];
  /**
   * How many DOM elements sit inside the unread subtrees, present ONLY when `unreadElements > 0`.
   * Keeps a capped snapshot honest even when `unread` names only a small sample of branch refs.
   */
  unreadElements?: number;
  /**
   * True when the count stopped at `UNREAD_COUNT_BUDGET`, so `unreadElements` is a lower bound and
   * the true number is larger.
   */
  unreadElementsCapped?: true;
  /**
   * True when the frontier itself did not fit in `MAX_UNREAD_BRANCHES`, so `unread` is a prefix of
   * the branches that were cut. Completion is then impossible from this read, and the difference
   * between "impossible" and "not attempted" is the whole point of saying so.
   */
  unreadOverflow?: true;
}

/** The most elements one snapshot walks. A larger page is cut and says so (`truncated`, `unread`). */
export const SNAPSHOT_MAX_NODES = 400;

interface SnapshotOptions {
  scope?: string | undefined;
  mode?: SnapshotMode | undefined;
  /**
   * The node cap from an agent's `look { limit }`. A read with it names only `MAX_UNREAD_SAMPLE` cut
   * branches. A complete read never passes it, so it gets the full frontier.
   */
  maxNodes?: number | undefined;
  maxDepth?: number | undefined;
  /**
   * Emit the scope element's OWN line before its descendants. Off by default (a scoped snapshot has
   * always been the subtree UNDER the scope); the completion re-read needs it, because the branch it
   * is re-reading is exactly the node the truncated walk stopped before emitting.
   */
  includeRoot?: boolean | undefined;
  /**
   * Add `[testid=…]` to the line of each control that carries one. Off by default, where it stays: a
   * test id cost +15% on the most-called read (see `formatLine`). A harness building a map of the app
   * asks for it, because a visible name is not an identity ("Open 2" is "Open 3" after the next issue)
   * and a test id is. It annotates lines that are already there; it never adds one.
   */
  ids?: boolean | undefined;
  /** Also measure the page for visible layout defects (`layout-audit.ts`). Off by default: it forces layout. */
  audit?: boolean | undefined;
  /** Also read each SVG chart's plotted shapes (`chart-geometry.ts`). Off by default: it forces layout. */
  charts?: boolean | undefined;
}

/**
 * Cap on how many cut branches one snapshot names.
 *
 * A hostile or merely huge DOM can cut thousands of siblings at once (a non-virtualized grid does it
 * routinely), and a frontier that large is neither affordable to send nor useful to re-read one at a
 * time. Fifty is well above what a real page's cut produces — the frontier is the branches at the
 * node cap, not the nodes themselves — and small enough that the list stays a hint rather than a
 * second snapshot. Past it the read declares `unreadOverflow` instead of quietly sending fewer.
 *
 * A complete read (`readCompleteTree`) re-reads every branch named here. It needs the full
 * frontier, so this cap stays at fifty for every read that does not pass `maxNodes`.
 */
export const MAX_UNREAD_BRANCHES = 50;

/**
 * Cap on how many cut branches a read with `maxNodes` names (#2648).
 *
 * `maxNodes` comes only from an agent's `look { limit }`. Fifty sibling refs on a read of eight
 * nodes made `unread` larger than the tree. Five refs are a sample: `unreadOverflow` says that the
 * list is not the whole frontier, and `unreadElements` says how much was not read.
 */
export const MAX_UNREAD_SAMPLE = 5;

/**
 * The most elements one read visits to count `unreadElements`. Past it the count stops and
 * `unreadElementsCapped` says that the true number is larger. Without a bound, every cut read walked
 * the whole uncut DOM to count it, which is the cost the node cap exists to prevent.
 */
export const UNREAD_COUNT_BUDGET = 2000;

/** Cheap skips that need no computed style (tags, overlays, aria-hidden, [hidden]). */
/**
 * Hidden by its own MARKUP — `aria-hidden="true"` or the `hidden` attribute.
 *
 * Split out of `skipEarly` so the walk can tell the two kinds of skip apart. A `<script>` or
 * Reticle's own HUD being absent from the tree explains nothing about the page; a subtree the app
 * marked hidden is exactly what a reader of an empty tree needs to know about.
 */
function hiddenByMarkup(el: Element): boolean {
  if ('true' === el.getAttribute('aria-hidden')) {
    return true;
  }
  return el instanceof HTMLElement && el.hidden;
}

function skipEarly(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName.toLowerCase())) {
    return true;
  }
  if (isIgnored(el)) {
    return true;
  } // Reticle overlay + known dev overlays
  return hiddenByMarkup(el);
}

function stateSuffix(el: Element): string {
  const states = getStates(el).filter(
    (s) =>
      s === ElementState.DISABLED ||
      s === ElementState.CHECKED ||
      s === ElementState.EXPANDED ||
      s === ElementState.PRESSED ||
      s === ElementState.FOCUSED,
  );
  return states.length > 0 ? ` [${states.join(',')}]` : '';
}

function formatLine(
  el: Element,
  depth: number,
  role: string,
  name: string,
  layout: string,
  /** The element's OWN text, when it has no accessible name to carry it. */
  ownText = '',
  /** Name the element's test id on its line (`SnapshotOptions.ids`). */
  withTestId = false,
  /** The row a control sits in (`rowLabel`), when the row says more than the control does. */
  row = '',
): string {
  const indent = '  '.repeat(depth);
  const value = getValue(el);
  // The label is the ACCESSIBLE NAME, and only that. A testid deliberately does not stand in for it.
  //
  // It read the other way for a while — "a testid stands in for the accessible name when there is
  // none" — describing a version that was measured and reverted. Naming testid-bearing generics and
  // minting refs for them costs +15% on the most-called read (65 nodes / 622 tokens against 58 / 540
  // on the bench app's dashboard), for handles the caller usually already has. `browser.test.ts`
  // holds that line and carries the numbers.
  //
  // So a display element with a testid and no name is not addressable FROM THE TREE, on purpose.
  // `reticle_look { action: "find", by: "testid", value }` reaches it directly for ~31 tokens, which is the right
  // tool for something you want to assert on rather than drive.
  const label = name;
  const namePart = label.length > 0 ? ` "${label}"` : '';
  const refPart = INTERACTIVE.has(role) || label.length > 0 ? ` (ref=${refs.refFor(el)})` : '';
  const valuePart = value !== undefined && value.length > 0 ? ` [value="${value}"]` : '';
  const layoutPart = layout.length > 0 ? ` [${layout}]` : '';
  // `[text="…"]` rather than a second quoted string: the bare quoted form already means the
  // ACCESSIBLE NAME, and two of them on one line would be unreadable. This is the element's own
  // text and never a descendant's, so a reader can tell whose it is — which is the whole complaint.
  const textPart = ownText.length > 0 ? ` [text="${ownText}"]` : '';
  const rowPart = row.length > 0 ? ` [row="${row}"]` : '';
  const testid = withTestId ? readTestId(el) : null;
  // Without a test id, the component it renders in is the next most stable identity a map can key on;
  // and where it is written, so a finding on it names the file to open.
  const info = withTestId ? identifyComponent(el) : null;
  const component = null === testid ? info?.componentStack[0] : undefined;
  const where = info?.source;
  let who = '';
  if (null !== testid) {
    who = ` [testid=${testid}]`;
  } else if (component !== undefined) {
    who = ` [component=${component}]`;
  }
  const idPart = `${who}${where === undefined ? '' : ` [src=${where.file}:${String(where.line)}]`}`;
  return `${indent}- ${role}${namePart}${refPart}${valuePart}${textPart}${rowPart}${layoutPart}${stateSuffix(el)}${idPart}`;
}

/** A container that holds one item of a list or table: its text tells its controls apart. */
const ROW_SELECTOR = 'li, tr, [role="row"], [role="listitem"], article';
/** The most characters of a row's text a control carries: a label, not the row's content. */
const ROW_LABEL_MAX = 40;

/**
 * The text of the row a control sits in, without the control's own name, cut to a short label.
 * Seen through Reticle Desktop on TodoMVC: every row's checkbox is "Toggle Todo", the interactive
 * snapshot printed identical lines, and "mark pay bills as completed" ticked a row by luck. Empty
 * when the row says no more than the control ("<li><a>Home</a></li>"), so a menu costs nothing.
 */
function rowLabel(el: Element, name: string): string {
  const row = el.parentElement?.closest(ROW_SELECTOR);
  if (null === row || row === undefined) {
    return '';
  }
  const text = (row.textContent ?? '').replace(/\s+/g, ' ').replace(name, '').trim();
  if (0 === text.length || name.includes(text)) {
    return '';
  }
  return text.length > ROW_LABEL_MAX ? `${text.slice(0, ROW_LABEL_MAX - 1)}…` : text;
}

/** A generic container's own text content, with no ref (kept lean — text isn't actionable). */
function formatTextLine(depth: number, text: string): string {
  return `${'  '.repeat(depth)}- text "${text}"`;
}

/**
 * Compact signature of an element's own layout when it is a grid/flex container. A layout
 * regression (e.g. grid columns 2 -> 3) leaves the role+text tree identical, so a role-only
 * snapshot is blind to it; this line makes it visible. Empty for non-container elements.
 */
function layoutSignature(style: CSSStyleDeclaration | null): string {
  if (null === style) {
    return '';
  }
  const display = style.display;
  // Grid track templates are the high-signal CLS case (column/row count + sizing) and there are
  // few grid containers per page. Flex is intentionally excluded: nearly every row is a flex
  // box, so signing them all floods the snapshot for little regression value.
  if ('grid' === display || 'inline-grid' === display) {
    const cols = style.gridTemplateColumns;
    return cols !== '' && cols !== 'none' ? `grid-cols:${cols}` : 'grid';
  }
  return '';
}

interface WalkCtx {
  lines: string[];
  nodes: number;
  truncated: boolean;
  mode: SnapshotMode;
  maxNodes: number;
  /** Meaningful nodes INTERACTIVE mode passed over — see the note where it is set. */
  leanSkipped: number;
  /** Subtrees skipped because their root was hidden — see the note where it is set. */
  hiddenSkipped: number;
  maxDepth: number;
  unread: string[];
  unreadElements: number;
  /** Elements the count may still visit (`UNREAD_COUNT_BUDGET`). */
  countBudget: number;
  unreadElementsCapped: boolean;
  /** How many cut branches this read names: `MAX_UNREAD_BRANCHES`, or `MAX_UNREAD_SAMPLE`. */
  unreadCap: number;
  unreadOverflow: boolean;
  countedUnread: Set<Element>;
  /** Cached ignore selector for this snapshot walk — avoids rebuilding it per node. */
  ignoreSel: string;
  /** Walk into subtrees an overlay library stamped aria-hidden (see `overlayStamped`). */
  throughOverlay?: boolean;
  /** Annotate each control's line with its test id (`SnapshotOptions.ids`). */
  ids?: boolean;
}

/** `aria-hidden` an overlay library (Radix's `aria-hidden` package) stamped, beside `data-aria-hidden`. */
const overlayStamped = (el: Element): boolean =>
  el.hasAttribute('data-aria-hidden') && 'true' === el.getAttribute('aria-hidden');

/** Append elements from a live HTMLCollection without spreading into a temporary array. */
function appendCollection(collection: HTMLCollection, into: Element[]): void {
  for (let i = 0; i < collection.length; i += 1) {
    const child = collection[i];
    if (child !== undefined) {
      into.push(child);
    }
  }
}

/**
 * Push direct, shadow, and same-origin iframe children into `into` without temporary array
 * allocations. When `ignoreSel` is provided, skips an iframe body that matches it.
 */
function pushPiercedChildren(parent: Element, into: Element[], ignoreSel?: string): void {
  appendCollection(parent.children, into);
  // A CLOSED root reports `shadowRoot === null` forever, but the registry captured it at the moment
  // `attachShadow` returned it. `query` has been able to reach that content since; the snapshot could
  // not, so the two tools disagreed about what is on the page — and the snapshot is the one an agent
  // reads to decide what to query for, which makes its omission the one that actually costs.
  const shadow = parent.shadowRoot ?? capturedRootOf(parent);
  if (shadow !== null) {
    appendCollection(shadow.children, into);
  }
  // Realm-aware: an iframe nested INSIDE another frame's body belongs to that frame's realm, so the
  // top window's constructor never matches it and nested embeds were silently never pierced.
  if (isFrame(parent)) {
    try {
      const body = parent.contentDocument?.body;
      if (
        body !== null &&
        body !== undefined &&
        (ignoreSel === undefined || 0 === ignoreSel.length || null === body.closest(ignoreSel))
      ) {
        appendCollection(body.children, into);
      }
    } catch {
      /* cross-origin frame — inaccessible by design */
    }
  }
}

/**
 * Count DOM elements across unread subtrees, draining one reused stack per root.
 *
 * Bounded by `ctx.countBudget` for the whole read. When the budget runs out, the count stops and
 * `ctx.unreadElementsCapped` is set, so the reader knows the count is a lower bound.
 */
function countUnreadSubtrees(roots: readonly Element[], ctx: WalkCtx): number {
  const { countedUnread: counted, ignoreSel } = ctx;
  const stack: Element[] = [];
  let total = 0;
  /** Count `el` and queue its children. False when the budget is spent and the count must stop. */
  const take = (el: Element): boolean => {
    if (ctx.countBudget <= 0) {
      ctx.unreadElementsCapped = true;
      return false;
    }
    ctx.countBudget -= 1;
    counted.add(el);
    total += 1;
    pushPiercedChildren(el, stack, ignoreSel);
    return true;
  };
  for (const root of roots) {
    if (counted.has(root) || (ignoreSel.length > 0 && null !== root.closest(ignoreSel))) {
      continue;
    }
    if (!take(root)) {
      return total;
    }
    while (stack.length > 0) {
      const current = stack.pop();
      // Descendants only need matches(): `root.closest` and top-down pruning already ruled out
      // ignored ancestors in the same tree, and iframe body checks cover frame crossings.
      if (
        current === undefined ||
        counted.has(current) ||
        (ignoreSel.length > 0 && current.matches(ignoreSel))
      ) {
        continue;
      }
      if (!take(current)) {
        return total;
      }
    }
  }
  return total;
}

/**
 * Record cut branches on the frontier and count every unread DOM element under them.
 *
 * `countRoots` defaults to `branches`. A depth cut passes `[parent]` as the branch to re-read
 * (because `scope` needs that root) while counting `children` (the unvisited elements beneath it).
 */
function recordUnread(
  branches: readonly Element[],
  ctx: WalkCtx,
  countRoots: readonly Element[] = branches,
): void {
  const { ignoreSel } = ctx;
  for (const branch of branches) {
    if (ignoreSel.length > 0 && null !== branch.closest(ignoreSel)) {
      continue;
    }
    if (ctx.unread.length < ctx.unreadCap) {
      ctx.unread.push(refs.refFor(branch));
    } else {
      ctx.unreadOverflow = true;
    }
  }
  ctx.unreadElements += countUnreadSubtrees(countRoots, ctx);
}

/**
 * The children to walk under `parent`, piercing boundaries a plain `.children` misses: an OPEN shadow
 * root renders as part of the element (web components / design systems), and a SAME-ORIGIN iframe's
 * body is real content. Cross-origin frames throw on access and are skipped by design. Without this,
 * an entire category of modern apps is invisible to reticle_snapshot (systematic false negative).
 */
function pierceChildren(parent: Element): Element[] {
  const out: Element[] = [];
  pushPiercedChildren(parent, out);
  return out;
}

/** Emit one element (if it earns a line) and descend into it. Split out of `walk` so the completion
 * re-read can start AT a branch root — the node the truncated walk stopped just before emitting. */
function visit(child: Element, depth: number, ctx: WalkCtx, inLive: boolean): void {
  const stampedOnly =
    true === ctx.throughOverlay &&
    overlayStamped(child) &&
    !isIgnored(child) &&
    !(child instanceof HTMLElement && child.hidden);
  if (!stampedOnly && skipEarly(child)) {
    // Only the hidden ones are counted. The others — <script>, <style>, Reticle's own HUD — are
    // noise the tree is SUPPOSED to omit, and counting them would put a number on every ordinary page and so
    // make the number mean nothing on the one page that needs it.
    if (hiddenByMarkup(child)) {
      ctx.hiddenSkipped += 1;
    }
    return;
  }
  // Resolve computed style ONCE per node (the dominant snapshot cost) and thread it into both the
  // display-none skip and the layout signature — was two forced style resolutions per node.
  const view = child.ownerDocument.defaultView;
  const style = view !== null ? view.getComputedStyle(child) : null;
  if (style !== null && 'none' === style.display) {
    ctx.hiddenSkipped += 1;
    return;
  }
  // Not painted, and takes no click: a closed drawer listed its controls, and a click on one gave
  // "outside the viewport". A child can set visibility back, so the walk goes on below it. Counted
  // once, at the root of the hidden part.
  if (style !== null && 'visible' !== style.visibility) {
    const parent = child.parentElement;
    if (null === parent || 'visible' === view?.getComputedStyle(parent).visibility) {
      ctx.hiddenSkipped += 1;
    }
    walk(child, depth, ctx, inLive);
    return;
  }
  // Its text is already in its parent's sentence (see directText); what it holds is still walked.
  if (style !== null && 'inline' === style.display && !inLive && foldsIntoParent(child)) {
    walk(child, depth, ctx, inLive);
    return;
  }
  const role = getRole(child);
  const name = getAccessibleName(child);
  const interactive = INTERACTIVE.has(role);
  // Announcements are exempt from leanness, and so is everything inside one: a live region whose
  // message sits in a child element would otherwise be included as a contentless `- generic`.
  const announce = inLive || announces(child, role);
  const lean = ctx.mode === SnapshotMode.INTERACTIVE && !announce;
  // An unnamed element's OWN text content — only consulted outside INTERACTIVE mode, so the
  // actionable-only view stays lean while FULL/meaningful views see content regressions.
  //
  // NOT restricted to `generic` any more, and that restriction was a content-losing bug. An element
  // carrying both a real role and its own text had that text DROPPED while a generic child's text
  // survived and printed one level in, so `<p>$29<span> / mo for 1</span></p>` came back as
  // `- paragraph` / `- text "/ mo for 1"` — which reads exactly like an interpolation that rendered
  // nothing. A reporter twice filed a copy defect from this against screens that were correct; the
  // second was a sentence whose two halves (`connects this project ` and ` .`) both vanished, leaving
  // only the `<b>` between them and making the spacing look broken.
  //
  // Skipped when it only repeats the accessible name: for a button the name IS its text, and printing
  // both would double every control on the page. A name from `aria-label` is not the text, so
  // `<output aria-label="Total">7</output>` keeps its 7, as Playwright's ariaSnapshot does. A named
  // CONTROL keeps no own text: its name says what it does, and its text is a glyph ("x", "⋯").
  const ownText = lean || (interactive && 0 < name.length) ? '' : directText(child);
  const text = textBesideName(ownText, name);
  // Layout signature for grid/flex containers — makes CLS/layout regressions visible.
  const layout = lean ? '' : layoutSignature(style);
  // Actionable WITHOUT an interactive role, which is most of the real web.
  //
  // `interactive` is a role test, and a large share of production UI carries no roles at all.
  // Measured on MarkText, a production Electron editor: `mode:"interactive"` returned an EMPTY tree
  // where `mode:"full"` found 47 nodes, because its whole block picker is `<div>`s. An empty tree is
  // indistinguishable from an empty page, and the tool description recommends this mode as the
  // default — so the cheaper view told an agent there was nothing to drive.
  //
  // NOT `data-testid` as a second signal. A testid marks what a TEST cares about, which is a superset
  // of what a driver can use: on the bench app's dashboard it takes the lean tree to 16 nodes / 175
  // tokens of which EIGHT are display elements (kpi-deploys, area-chart, activity-feed, brand), which
  // the benchmark reads as a 4% verification-efficiency regression. It also does not help the
  // roleless case — MarkText's controls carry no testid either. `leanSkipped` is what covers that:
  // an empty tree that says how many it passed over is no longer an empty page.
  //
  // NOT `cursor: pointer` either, which is worse: interactive goes from 0 nodes / 72 tokens to
  // 180 / 870 against a FULL snapshot of 47/424, because the pointer cursor is inherited and every
  // wrapper div inside a clickable row matches. A signal that cannot tell a control from its
  // ancestors cannot decide what a control is.
  const actionable = interactive;
  // A testid is not in this expression, and that is the decision rather than an omission.
  //
  // A testid alone does not make an element meaningful: including it cost +15% on `full`, which is
  // the DEFAULT mode and therefore the most-called read in the product. An element marked only by a
  // testid, with no role, name or text, is reached with `reticle_look { action: "find", by: "testid", value }`
  // instead. A/B in `browser.test.ts`.
  const meaningful =
    actionable || role !== 'generic' || name.length > 0 || text.length > 0 || layout.length > 0;
  const include = lean ? actionable : meaningful;
  // Counted, not just skipped. An empty INTERACTIVE tree is indistinguishable from an empty page,
  // and on a real app the difference is everything: MarkText's block picker is 20+ live controls
  // that carry no role, no testid and no pointer cursor, so the lean view is empty while the app is
  // full of things to drive. Knowing how many were passed over is what turns "" into "look again in
  // full mode" — see the note the snapshot tool builds from this.
  if (lean && !include && meaningful) {
    ctx.leanSkipped += 1;
  }
  if (include) {
    ctx.nodes += 1;
    ctx.lines.push(
      // A bare `- text` line only for a GENERIC container, where there is no role worth keeping.
      // Any other role keeps its line and carries the text as a field, because "- text" would throw
      // away what kind of element it was, which is half of what a snapshot is for.
      'generic' === role && 0 === name.length && text.length > 0 && 0 === layout.length
        ? formatTextLine(depth, text)
        : formatLine(
            child,
            depth,
            role,
            name,
            layout,
            text,
            true === ctx.ids,
            lean && interactive ? rowLabel(child, name) : '',
          ),
    );
    walk(child, depth + 1, ctx, announce);
  } else {
    walk(child, depth, ctx, announce);
  }
}

function walk(parent: Element, depth: number, ctx: WalkCtx, inLive = false): void {
  const children = pierceChildren(parent);
  if (depth > ctx.maxDepth) {
    // Cut exactly like the node cap: this subtree is UNREAD, not absent. It used to return here
    // with nothing said, so a deeply nested form read as a page without it.
    if (children.length > 0) {
      ctx.truncated = true;
      recordUnread([parent], ctx, children);
    }
    return;
  }
  for (let index = 0; index < children.length; index += 1) {
    if (ctx.nodes >= ctx.maxNodes) {
      ctx.truncated = true;
      // Everything from here on is unread, not absent. Naming the frontier is what makes the cut
      // recoverable — see `unread` on SnapshotResult.
      recordUnread(children.slice(index), ctx);
      return;
    }
    const child = children[index];
    if (child !== undefined) {
      visit(child, depth, ctx, inLive);
    }
  }
}

/**
 * The APP's open dialogs. Reticle's own panels use `role="region"` (not `dialog`) so they are not
 * mistaken for the application's modal layer by snapshot hints, query orientation, or a library's
 * outside-click walk — see #783. Anything that still carries `role="dialog"` inside Reticle's overlay is
 * excluded here via `isReticleOverlay`.
 */
function collectDialogs(root: ParentNode): string[] {
  const nodes = root.querySelectorAll('[role="dialog"], dialog[open], [aria-modal="true"]');
  const names: string[] = [];
  for (const node of nodes) {
    if (isReticleOverlay(node)) {
      continue;
    }
    if (isVisible(node)) {
      names.push(getAccessibleName(node) || '(unnamed dialog)');
    }
  }
  return names;
}

/**
 * Status for a snapshot, with uninformative defaults OMITTED.
 *
 * `reticle_act` already follows this rule — "fields at their uninformative default are omitted so a
 * clean action collapses to its consequence" — and snapshot did not, so every response carried
 * `visibleDialogs: []` whether or not a dialog existed. An empty array is the overwhelmingly common
 * case, so the field was almost pure repetition; a reader learns nothing from its presence and
 * everything from it.
 */
/**
 * A focus-trap modal (Radix and friends) marks every sibling of the portal root aria-hidden. The
 * snapshot walk correctly skips aria-hidden subtrees, so a whole-page snapshot can return only the
 * overlay's own nodes and nothing else -- indistinguishable from "this page is empty". If the
 * overlay's cleanup is stuck (common on a throttled tab), every later action then dispatches with no
 * effect because the overlay genuinely captures pointer events. Say so instead of returning a
 * near-empty tree with no explanation. (#397)
 */
/** An open dialog, as overlay libraries and native dialogs mark one. */
const MODAL_SELECTOR = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]';

function overlayHidingPage(root: ParentNode): string | undefined {
  // Only meaningful for a whole-page snapshot; a scoped snapshot is the subtree the caller chose.
  if (root !== document.body) {
    return undefined;
  }
  const dialogs = document.body.querySelectorAll(
    '[role="dialog"], dialog[open], [aria-modal="true"]',
  );
  let modal: Element | undefined;
  /**
   * A candidate that is present but does NOT compute visible.
   *
   * The visible check is the right primary test — it is what tells an open modal from a closed one
   * still in the DOM. But it fails CLOSED in the one state this function exists to explain: when
   * every node on the page computes hidden, the modal computes hidden too, and the explainer for an
   * empty tree goes silent exactly when the tree is emptiest (#672 hit this with a dialog that had
   * just opened). A check that cannot fire in its own failure case is not a check.
   *
   * Falling back to it is safe because the visibility of the CANDIDATE was never the evidence. The
   * evidence is the condition below — every other child of body carrying `aria-hidden="true"` —
   * which is a focus trap's signature and does not happen by accident on a healthy page.
   */
  let hiddenCandidate: Element | undefined;
  for (const d of dialogs) {
    // Never OUR overlay. Reticle's HUD must not be able to explain the app's absence with itself:
    // that turns "the page did not render" into "an overlay is covering it", which sends the reader
    // to dismiss a panel that was never the problem.
    if (isReticleOverlay(d)) {
      continue;
    }
    if (isVisible(d)) {
      modal = d;
      break;
    }
    hiddenCandidate ??= d;
  }
  modal ??= hiddenCandidate;
  if (modal === undefined) {
    return undefined;
  }
  const modalEl = modal;
  const outside = Array.from(document.body.children).filter((c) => !c.contains(modalEl));
  if (0 === outside.length) {
    return undefined;
  }
  if (!outside.every((c) => 'true' === c.getAttribute('aria-hidden'))) {
    return undefined;
  }
  return (
    'the rest of the page is aria-hidden behind an open overlay (a focus-trap modal), so this ' +
    'snapshot shows only the overlay. If it will not close its cleanup may be stuck on a throttled ' +
    'tab: dismiss the overlay, or snapshot with { scope } inside it.'
  );
}

function buildStatus(root: ParentNode): SnapshotStatus {
  const visibleDialogs = collectDialogs(root);
  const overlay = overlayHidingPage(root);
  const lang = pageLang();
  return {
    route: pageRoute(),
    title: document.title,
    ...(lang !== undefined ? { lang } : {}),
    ...(visibleDialogs.length > 0 ? { visibleDialogs } : {}),
    ...(overlay !== undefined ? { overlayHidingPage: overlay } : {}),
  };
}

/** Build the semantic accessibility snapshot of the page or a subtree. */
export function buildSnapshot(options: SnapshotOptions = {}): SnapshotResult {
  const mode = options.mode ?? SnapshotMode.FULL;
  const scope = options.scope?.trim();
  let scopeEl: Element | null = document.body;
  if (undefined !== scope && '' !== scope) {
    scopeEl = refs.resolve(scope);
    if (null === scopeEl) {
      try {
        scopeEl = document.querySelector(scope);
      } catch {
        // A malformed selector is a missing scope, never a whole-page read.
      }
    }
  }
  // A given-but-missing scope snapshots NOTHING and says so — never a silent whole-page fallback.
  const scopeMissing = null === scopeEl;
  const root = scopeEl ?? document.body;
  const status = buildStatus(root);

  if (scopeMissing) {
    return { tree: '', status, nodes: 0, truncated: false, scopeMissing: true };
  }
  if (mode === SnapshotMode.STATUS) {
    return { tree: '', status, nodes: 0, truncated: false };
  }

  const ctx: WalkCtx = {
    lines: [],
    nodes: 0,
    leanSkipped: 0,
    hiddenSkipped: 0,
    truncated: false,
    mode,
    // A caller's `limit` can only make a read smaller than the walk's own cap.
    maxNodes: Math.max(1, Math.min(options.maxNodes ?? SNAPSHOT_MAX_NODES, SNAPSHOT_MAX_NODES)),
    maxDepth: options.maxDepth ?? 20,
    unread: [],
    unreadElements: 0,
    countBudget: UNREAD_COUNT_BUDGET,
    unreadElementsCapped: false,
    unreadCap: undefined === options.maxNodes ? MAX_UNREAD_BRANCHES : MAX_UNREAD_SAMPLE,
    unreadOverflow: false,
    countedUnread: new Set<Element>(),
    ignoreSel: ignoreSelector(),
    ...(true === options.ids ? { ids: true } : {}),
  };
  if (true === options.includeRoot) {
    visit(root, 0, ctx, false);
  } else {
    walk(root, 0, ctx);
  }
  // Nothing at all, while an open dialog sits in a subtree an overlay stamped aria-hidden (a second
  // overlay — a tooltip, a toast — hid the dialog's own portal): the dialog IS what is on screen.
  // An agent got an empty tree over "Copy this now" and could neither read nor press its button.
  if (0 === ctx.nodes && root === document.body) {
    ctx.throughOverlay = true;
    for (const child of Array.from(root.children)) {
      if (overlayStamped(child) && null !== child.querySelector(MODAL_SELECTOR)) {
        visit(child, 0, ctx, false);
      }
    }
    ctx.throughOverlay = false;
  }
  return {
    tree: ctx.lines.join('\n'),
    status,
    nodes: ctx.nodes,
    truncated: ctx.truncated,
    // Only when the tree is empty: on any other result it is a number nobody reads, paid for on
    // every snapshot. `querySelectorAll` on an empty container is the cheapest possible count.
    ...(0 === ctx.nodes ? { domElements: root.querySelectorAll('*').length } : {}),
    ...(ctx.leanSkipped > 0 ? { leanSkipped: ctx.leanSkipped } : {}),
    ...(ctx.hiddenSkipped > 0 ? { hiddenSkipped: ctx.hiddenSkipped } : {}),
    ...(ctx.unread.length > 0 ? { unread: ctx.unread } : {}),
    ...(ctx.unreadElements > 0 ? { unreadElements: ctx.unreadElements } : {}),
    ...(ctx.unreadElementsCapped ? { unreadElementsCapped: true as const } : {}),
    ...(ctx.unreadOverflow ? { unreadOverflow: true as const } : {}),
    ...(true === options.audit ? { audit: auditLayout(root) } : {}),
    ...(true === options.charts ? { charts: readCharts(root) } : {}),
  };
}
