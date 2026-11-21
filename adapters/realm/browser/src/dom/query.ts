import {
  type ElementDescriptor,
  type ElementQuery,
  type MatchResult,
  type PresentRegion,
  type NearestTarget,
  type QueryEmptyHint,
  type QueryResult,
} from '@reticlehq/core';
import {
  ALTERNATIVE_TESTID_ATTRS,
  DEFAULT_TESTID_ATTR,
  ElementState,
  QueryBy,
  REDACTED_VALUE,
  TRANSPORT_LIMITS,
} from '@reticlehq/core/page';
import { isElement, isFrame } from './realm.js';
import { capturedRootOf } from './shadow-registry.js';
import { getAccessibleName, getRole, describe, getStates } from './a11y.js';
import {
  intersectsViewport,
  isHiddenByAriaOnly,
  isHiddenSubtree,
  isInViewport,
  isPainted,
  isRenderedOutsideAriaHidden,
  isVisible,
  isNonRendered,
} from './visibility.js';
import { dialogCovering, isIgnored, isReticleOverlay, isWordsIgnored } from './dom-ignore.js';
import { hitTestOccluder } from './occlusion.js';
import { isSensitiveKey } from '@/security/serialization.js';
import { declaredTestids } from '@/registry/capabilities.js';
import { refs } from './addressing/refs.js';
import {
  firstIn,
  firstListIn,
  hintRoots,
  pageContent,
  refScopeRoot,
  resolveContainers,
} from './scope-roots.js';
import { clearOfVirtualized } from './virtualized.js';
import { getTestIdAttr, readTestId, testIdSelector } from './addressing/testid-attr.js';
import { stableSelectorFor } from './stable-selector.js';
import {
  fuzzyVisibleText,
  normaliseVisibleText,
  comparableText,
  foldTypography,
  textMatches,
  unreadableMatch,
} from './text-match.js';
import { pageRoute } from '@/security/page-location.js';
import { elementsUnder, findIn, queryByRoleAndName } from './query-finders.js';
import { INTERACTIVE } from './snapshot.js';

const MAX_PRESENT_TESTIDS = 12;
/**
 * The text a user can actually SEE under `el`, in document order.
 *
 * NOT `textContent`, which is what every caller here used to read, and which is a different
 * question with the same shape. `textContent` includes `<script>` and `<style>` bodies, `hidden`
 * and `display:none` subtrees, and `aria-hidden` ones - so a string that a re-render destroyed
 * still answers "present" while it survives in a server-render payload, and a price the app never
 * showed answers "present" from a collapsed panel. Both were reported from the field against
 * `splitText`, whose ENTIRE job is to say "that text IS on the page": a presence claim sourced
 * from text nobody can see is the one thing it must never make.
 *
 * Text nodes are filtered individually rather than whole subtrees being accepted or rejected,
 * because `isIgnored` answers "is this element ours", and Reticle's HUD makes ANCESTORS of itself
 * lie: `<body>` is not ours and passes, while `body.textContent` carries the HUD's own button
 * labels. Walking down and dropping the HUD's nodes where they live keeps the app's text and
 * leaves ours out, which pointing an agent at "Pause" or "Export" did not.
 */
function visibleTextOf(el: Element, memo: Map<Element, boolean>): string {
  // A hidden root hides its whole subtree: nothing under it is visible, so none of it is read.
  if (isHiddenSubtree(el, memo) || isNonRendered(el) || isWordsIgnored(el) || isUnshownOption(el)) {
    return '';
  }
  const visible = isVisible(el, memo);
  const apart = laysOutApart(el);
  let text = '';
  for (const node of el.childNodes) {
    if (Node.TEXT_NODE === node.nodeType && visible) {
      text += node.textContent ?? '';
    } else if (isElement(node)) {
      // A hidden child adds no word and no break, and reading its style to ask would cost a style
      // resolution for each hidden node.
      if (isHiddenSubtree(node, memo)) {
        continue;
      }
      // A child the layout sets apart reads as a separate word: "found by" and "CI" in two flex
      // items with no space node between them read "found byCI", which no phrase check can match.
      const own = visibleTextOf(node, memo);
      text += apart || ownBox(node) ? ` ${own} ` : own;
    }
  }
  return text;
}

/** The tag of a dropdown's option, as `tagName` reads it. */
const OPTION_TAG = 'OPTION';

/**
 * An option a closed dropdown does not show: a single-choice `<select>` shows its selected option
 * only. Seen on a long task: "check that the page shows "Option 2"" held while "Option 1" was
 * chosen, because every option's text read as text on the page. A list box that shows its options
 * (`multiple`, or `size` above 1) shows them all.
 */
function isUnshownOption(el: Element): boolean {
  if (OPTION_TAG !== el.tagName) {
    return false;
  }
  const select = el.closest('select');
  if (null === select || select.multiple || 1 < select.size) {
    return false;
  }
  return !(el as HTMLOptionElement).selected;
}

/** A flex or grid container lays its children out as separate boxes, whatever they are. */
function laysOutApart(el: Element): boolean {
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display ?? '';
  return display.includes('flex') || display.includes('grid');
}

/** An element that is its own box rather than a run of text inside its parent's line. */
function ownBox(el: Element): boolean {
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display ?? 'inline';
  return !display.startsWith('inline') && 'contents' !== display;
}

/**
 * Every open shadow root at or beneath `root`, in document order.
 *
 * A closed root is deliberately unreachable - `element.shadowRoot` is null by design, and the SDK
 * reports that as a blind spot rather than pretending to see through it.
 */
/**
 * A same-origin `<iframe>`'s body, or null when the document is unreachable.
 *
 * Cross-origin access THROWS in some engines and yields null in others, so both are handled - and
 * both mean the same thing here: not ours to read. That case is not a silent skip, it is reported
 * separately as a declared blind spot.
 */
function readableFrameBody(frame: HTMLIFrameElement | HTMLFrameElement): HTMLElement | null {
  try {
    return frame.contentDocument?.body ?? null;
  } catch {
    return null;
  }
}

/** How deep to follow frames-inside-frames before giving up. Real consoles nest one, maybe two. */
const FRAME_DEPTH_MAX = 3;

/**
 * Every root beneath the scope that the page can read but `querySelectorAll` will not reach:
 * open shadow roots, and the documents of SAME-ORIGIN iframes.
 *
 * The iframe half was measured missing: a same-origin frame whose text the page could read straight
 * off `contentDocument` returned zero matches from `query`, and coverage said nothing about it - the
 * worst combination, an absent-element answer for content that is right there. Cross-origin frames
 * are a genuinely different case and stay unread; they are declared instead.
 */
export function embeddedRootsUnder(root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  const walk = (node: ParentNode, depth: number): void => {
    for (const el of node.querySelectorAll<HTMLElement>('*')) {
      const shadow = el.shadowRoot ?? capturedRootOf(el);
      if (shadow !== null) {
        // A ShadowRoot is a DocumentFragment. The local query helpers only call querySelectorAll on
        // the container, and every call site only reads from it.
        found.push(shadow as unknown as HTMLElement);
        walk(shadow, depth); // nested web components
        continue;
      }
      if (depth >= FRAME_DEPTH_MAX) {
        continue;
      }
      if (!isFrame(el)) {
        continue;
      }
      const body = readableFrameBody(el);
      if (null === body) {
        continue;
      } // cross-origin - declared, not searched
      found.push(body);
      walk(body, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

/**
 * NOTE ON COST. The walk above is a `querySelectorAll('*')` over the container, and `reticle_query` is
 * a hot-path tool, so every query on every app pays it - including the overwhelming majority that hold
 * no web components.
 *
 * A cache invalidated by a MutationObserver was written and then REMOVED, because it is not sound:
 * `attachShadow` on an element that is already in the document mutates only the shadow tree, which an
 * observer watching documentElement's subtree never sees. The cached "no shadow roots here" would
 * persist and the content would be silently missed - a false negative indistinguishable from a genuinely
 * absent element, which is the exact bug the piercing was added to fix.
 *
 * Correctness wins until there is a measurement saying the walk actually matters. The allocation is
 * avoided (iterate the live NodeList rather than copying it); the traversal itself stays.
 */
/**
 * Run the query against the light DOM AND every open shadow root beneath the scope.
 *
 * A single querySelectorAll call only walks the root it starts from, so a control inside a web
 * component returned zero matches on a completely healthy page - a miss indistinguishable from a
 * genuinely absent element. The snapshot has always pierced open roots; this makes `query` agree
 * with it.
 */
function findCandidates(query: ElementQuery): {
  candidates: HTMLElement[];
  scopeMissing: boolean;
  scopeMatches: number;
} {
  const { containers, scopeMissing } = resolveContainers(query.scope);
  const scopeMatches = containers.length;
  // A given-but-missing scope searches NOTHING - never the whole page. The empty result plus the
  // scopeMissing flag is what keeps "gone scope" distinct from "absent element".
  if (0 === scopeMatches) {
    return { candidates: [], scopeMissing: true, scopeMatches };
  }
  // `self: true` asks for the container ITSELF, which every other path excludes by construction.
  // A layout element with no role, name, testid or own text is unreachable by any semantic locator,
  // and it is routinely the element carrying the handler - "click the empty space in this row" is a
  // real user action that was simply not expressible. When `text` is also present, check the root's
  // combined subtree text: that is the recovery for prose split across child elements, which no
  // ordinary text query can match. Requires a scope: without one there is no root to return, and
  // answering `document.body` would be a wrong answer wearing the shape of one.
  if (true === query.self) {
    if (query.scope === undefined) {
      return { candidates: [], scopeMissing, scopeMatches };
    }
    // The SAME visible-text rule the splitText hint uses, and it has to be: this path is the retry
    // that hint suggests. Read through `textContent`, the two agreed with each other and disagreed
    // with the page - a scope whose script payload or hidden subtree still held the string came
    // back as a match, and the assertion built on it returned a verdict of `yes` for text that had
    // already been destroyed. A recovery that can only be reached by following a claim of presence
    // must be decided by the same evidence as the claim.
    const visibleMemo = new Map<Element, boolean>();
    const selves = containers.filter(
      (container) =>
        !isIgnored(container) &&
        (query.text === undefined ||
          textMatches(visibleTextOf(container, visibleMemo), query, query.text)),
    );
    return { candidates: selves, scopeMissing, scopeMatches };
  }
  const seen = new Set<HTMLElement>();
  const out: HTMLElement[] = [];
  // A text search reads the app's words only: the HUD's never prove a text claim, hatch open or not.
  // A text search reads what a person sees: a closed dropdown's other options are not on screen.
  const ignored =
    wantedTextOf(query) === undefined
      ? isIgnored
      : (el: Element): boolean => isWordsIgnored(el) || isUnshownOption(el);
  const collect = (els: HTMLElement[]): void => {
    for (const el of els) {
      if (seen.has(el)) {
        continue;
      } // reachable from both host and root - count once
      // The whole-document root reaches `<head>` too; its payloads (title, style) are not page
      // content an agent can read or drive (#1781).
      if (!pageContent(el, query.scope)) {
        continue;
      }
      // Reticle's OWN UI is not part of the app under test. `snapshot` has always excluded it; query
      // did not, so the presenter panel and the annotator answered `by: role` like app controls -
      // on a production-sized dashboard, 7 of the 40 buttons an agent could see were ours
      // ("Pause", "End", "Chat", "Export"). Two of those
      // share a NAME with a real control on that page, so an agent resolving "Export" could drive the
      // observer instead of the app and then reason about the result. Filtered here, at the one
      // collection point, so every entry path (by role/text/testid, shadow roots, scoped) is covered.
      if (ignored(el)) {
        continue;
      }
      seen.add(el);
      out.push(el);
    }
  };
  for (const container of containers) {
    collect(findIn(container, query));
    for (const embedded of embeddedRootsUnder(container)) {
      collect(findIn(embedded, query));
    }
  }
  return { candidates: out, scopeMissing, scopeMatches };
}

/** Longest attribute value returned; one enormous href must not blow the response budget. */
export const ATTR_VALUE_MAX = 512;
/** Most attributes projected per element - a guard against a caller asking for everything. */
const ATTR_KEYS_MAX = 12;

/**
 * Read the requested attributes off an element.
 *
 * Absent attributes are OMITTED rather than returned empty, so "not present" and "present but blank"
 * stay distinguishable. Credential-bearing names are redacted with the same rule the network and
 * storage paths use - a projection API must not become an exfiltration path.
 */
function projectAttrs(el: Element, keys: readonly string[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const key of keys.slice(0, ATTR_KEYS_MAX)) {
    const raw = el.getAttribute(key);
    if (null === raw) {
      continue;
    }
    out[key] = isSensitiveKey(key) ? REDACTED_VALUE : raw.slice(0, ATTR_VALUE_MAX);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Whether a pointer at the element's hit point reaches it. The cover test is `hitTestOccluder`, the
 * one `act` reports `occluded` from, so Reticle's own UI never counts as a cover. An element with no
 * layout box has nothing to hit-test, and `visible` alone answers for it.
 */
function receivesPointer(el: Element, memo?: Map<Element, boolean>): boolean {
  if (!isVisible(el, memo)) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (0 === rect.width || 0 === rect.height) {
    return true;
  }
  return isInViewport(el, memo) && null === hitTestOccluder(el, rect);
}

function inState(el: Element, state: ElementState, memo?: Map<Element, boolean>): boolean {
  // inViewport is computed on demand rather than listed in getStates, so it stays assertable without
  // adding a state to every element in every snapshot (it would bloat the wire and churn every
  // describe). The predicate path is the only consumer that needs it. (#398)
  if (ElementState.IN_VIEWPORT === state) {
    return isInViewport(el, memo);
  }
  if (ElementState.RECEIVES_POINTER === state) {
    return receivesPointer(el, memo);
  }
  // `visible` and `hidden` are what `isVisible` answers. `getStates` builds every other state too,
  // and a hidden candidate has no use for them: a page of hidden editors pays for each one.
  if (ElementState.VISIBLE === state) {
    return isVisible(el, memo);
  }
  if (ElementState.HIDDEN === state) {
    return !isVisible(el, memo);
  }
  if (ElementState.PAINTED === state) {
    return isPainted(el, memo);
  }
  return getStates(el, isVisible(el, memo)).includes(state);
}

/**
 * How many matches are DESCRIBED, however many are found.
 *
 * describe() is the expensive part of a query: it resolves the accessible name and forces a style
 * computation for every ancestor to decide visibility. Describing every match on a page with
 * thousands of them freezes the main thread for seconds - and then the wire discards all but the
 * first `MAX_COLLECTION_ITEMS` anyway, so the work past that point was never observable by anyone.
 * Matching one to the other means the cost of a broad query is bounded by the transport rather than
 * by the size of the page.
 */
const MAX_DESCRIBED = TRANSPORT_LIMITS.MAX_COLLECTION_ITEMS;

/**
 * Match an element predicate against the live DOM.
 *
 * `count` is every match; `elements` is the described prefix. Keeping those separate is what lets
 * "how many?" stay exact while the answer stays affordable.
 */
export function matchQuery(
  query: ElementQuery,
  state?: ElementState,
  limit: number = MAX_DESCRIBED,
  /**
   * A predicate's question, "is this text on the page", answered as a reader would. A `find` keeps
   * asking for elements whose own text holds it, and names the container in its hint instead.
   */
  wholePhrase = true,
  diagnose: boolean = true,
  fullText = false,
  /** Ask for the proof that a ref scope and every match are outside each virtualized list (#2298). */
  proveOutsideVirtualized = false,
): MatchResult {
  // NO blanket try/catch here. It would turn ANY exception during candidate-finding into
  // `elements = []`, which is the same lie as the `default` arm above: a query that could not run
  // reporting that the element is not on the page. The one failure it would plausibly guard - a scope
  // selector that matches nothing - is already handled explicitly and distinctly, as `scopeMissing`,
  // so all that is left is a net that converts real faults into false negatives.
  const found = findCandidates(query);
  const scopeMissing = found.scopeMissing;
  // A phrase a reader sees whole matches whole: with no element whose own text holds it, the
  // tightest element whose visible text does is the match — the same one the splitText hint names.
  const wanted = wholePhrase && textOnly(query) ? wantedTextOf(query) : undefined;
  const scopes = 0 === found.candidates.length ? resolveContainers(query.scope).containers : [];
  const owner =
    wanted === undefined
      ? undefined
      : firstIn(scopes, (scope) => splitTextOwner(scope, wanted, query));
  const elements: HTMLElement[] = owner === undefined ? found.candidates : [owner];
  // One visibility cache for the synchronous pass: styles and ancestor clipping metadata resolve
  // once per unique node. Unclipped chains short-circuit; clipped candidates still intersect their
  // own boxes, because a descendant can overflow back into view from a clipped container.
  const visMemo = new Map<Element, boolean>();
  const filtered =
    state === undefined ? elements : elements.filter((el) => inState(el, state, visMemo));
  const attrs = query.attrs;
  // Full text is bounded by how MANY elements carry it, so the response stays inside the transport's
  // character budget; `count` still says how many matched.
  const cap = fullText
    ? Math.min(MAX_DESCRIBED, TRANSPORT_LIMITS.MAX_FULL_TEXT_ELEMENTS)
    : MAX_DESCRIBED;
  const described = filtered.slice(0, Math.max(0, Math.min(limit, cap)));
  // Stamp `inViewport` when more than one match is described (ambiguity ranking, #886) OR when the
  // caller explicitly filtered by that state (so the evidence proves the verdict, #1279). Omitted
  // from unfiltered single-match and snapshot-wide describes to avoid bloat (#398).
  const stampViewport = described.length > 1 || ElementState.IN_VIEWPORT === state;
  const descriptors: ElementDescriptor[] = described.map((el) => {
    const base = describe(el, visMemo, fullText);
    if (
      stampViewport &&
      isInViewport(el, visMemo) &&
      !base.states.includes(ElementState.IN_VIEWPORT)
    ) {
      base.states.push(ElementState.IN_VIEWPORT);
    }
    if (ElementState.PAINTED === state) {
      base.states.push(ElementState.PAINTED);
    }
    if (attrs === undefined || 0 === attrs.length) {
      return base;
    }
    const projected = projectAttrs(el, attrs);
    return projected === undefined ? base : { ...base, attrs: projected };
  });
  const covered = dialogCovering(filtered);
  const unreadable = wantedTextOf(query) === undefined ? undefined : unreadableMatch(described);
  // Only a ref scope can give the proof: it names one live element, and the search stays below it.
  const scopeRoot = proveOutsideVirtualized ? refScopeRoot(query.scope) : undefined;
  const outside = scopeRoot !== undefined && clearOfVirtualized([scopeRoot], filtered);
  return {
    matched: filtered.length > 0,
    count: filtered.length,
    elements: descriptors,
    ...(fullText ? { fullText: true as const } : {}),
    ...(outside ? { outsideVirtualized: true as const } : {}),
    ...(scopeMissing ? { scopeMissing: true } : {}),
    ...(found.scopeMatches > 1 ? { scopeMatches: found.scopeMatches } : {}),
    // One owner stands for every split copy, so `count` is not a number of copies here.
    ...(owner === undefined ? {} : { splitOwner: true as const }),
    ...(covered === undefined ? {} : { coveredBy: covered }),
    ...(unreadable === undefined ? {} : { unreadable }),
    // On a MISS, carry the same diagnosis `runQuery` has always returned. MATCH is the command every
    // PREDICATE uses, so without this a failed assertion was a dead end ("no element matched") while
    // the identical failure through reticle_query listed the testids that ARE present. Computed only
    // when there is nothing to report, so the hot path pays nothing.
    ...(0 === filtered.length ? { hint: buildEmptyHint(query, state, diagnose) } : {}),
  };
}

function resolveLabelledBy(el: Element): string | undefined {
  const ids = el.getAttribute('aria-labelledby');
  if (null === ids) {
    return undefined;
  }
  let text = '';
  for (const id of ids.split(/\s+/)) {
    const t = el.ownerDocument.getElementById(id)?.textContent?.trim();
    if (t !== undefined && t.length > 0) {
      text = text.length > 0 ? `${text} ${t}` : t;
    }
  }
  return text.length > 0 ? text : undefined;
}

const CONTAINER_ROLES = [
  'list',
  'listbox',
  'grid',
  'table',
  'tree',
  'treegrid',
  'dialog',
  'alertdialog',
  'navigation',
  'main',
  'banner',
  'form',
  'search',
  'menu',
  'menubar',
  'tablist',
] as const;

/** Structural clusters of the page - the successor to the raw testid list in zero-match hints. */
function buildPresentRegions(query: ElementQuery): PresentRegion[] {
  const roots = hintRoots(query.scope);
  const regions: PresentRegion[] = [];
  for (const role of CONTAINER_ROLES) {
    const containers = roots.flatMap((root) => queryByRoleAndName(root, role, undefined));
    for (const el of containers) {
      // Reticle's HUD is not the app's modal layer — listing it here sent agents to dismiss a panel
      // that was never the problem (#783).
      if (isReticleOverlay(el)) {
        continue;
      }
      const name =
        el.getAttribute('aria-label') ??
        resolveLabelledBy(el) ?? // aria-labelledby is an element ID - resolve it to the referenced TEXT
        readTestId(el) ??
        undefined;
      const children = el.querySelectorAll('[role]');
      const sample: string[] = [];
      for (const child of children) {
        if (sample.length >= 3) {
          break;
        }
        const childRole = child.getAttribute('role');
        const childName =
          child.getAttribute('aria-label') ??
          readTestId(child) ??
          child.textContent?.trim().slice(0, 40) ??
          '';
        if (childRole !== null && childName.length > 0) {
          sample.push(`${childRole}[${childName}]`);
        }
      }
      const region: PresentRegion = { role, childCount: children.length, sample };
      if (name !== undefined && name.length > 0) {
        region.name = name;
      }
      regions.push(region);
      if (regions.length >= 10) {
        return regions;
      }
    }
  }
  return regions;
}

/**
 * The tightest single element whose SUBTREE text carries `wanted`, when no element's OWN text does.
 *
 * `by: text` matches an element's direct text nodes (`directText`), so a label rendered across
 * several child nodes — `v-html`, an inline `<span>` per word, a highlighted substring — exists on
 * the page and matches nothing. The two channels disagree by construction: `act_and_wait` reports
 * `appeared` by concatenating an added subtree, so the string an agent is most likely to copy into
 * its next predicate is exactly the shape this query cannot find.
 *
 * That failure is indistinguishable from the element being absent, which is the expensive half: the
 * agent reads "no element matched", concludes the app did not render, and reports a bug against
 * correct code.
 *
 * Returns the DEEPEST container rather than the first, because every ancestor up to `<body>` also
 * contains the string and naming `<body>` is not a locator. The deepest one is the tightest scope
 * that still holds the whole string, which is the one worth pasting back.
 */
function splitTextOwner(
  container: HTMLElement,
  wanted: string,
  query: ElementQuery,
): HTMLElement | undefined {
  let best: HTMLElement | undefined;
  let bestDepth = -1;
  // One memo for the whole pass: the visibility walk is O(depth) per element and every sibling
  // shares its ancestors. Scoped to this synchronous pass, never module-level - see the shadow-root
  // note above for why a cache that outlives one pass is unsound here.
  const memo = new Map<Element, boolean>();
  for (const el of elementsUnder(container)) {
    if (isIgnored(el)) {
      continue;
    } // never point an agent at Reticle's own UI
    if (!pageContent(el, query.scope)) {
      continue;
    } // <title> text must not anchor a split match
    // The query's own case rule: a case-exact check that missed only on case is not "split".
    if (!textMatches(visibleTextOf(el, memo), query, wanted)) {
      continue;
    }
    let depth = 0;
    for (let parent = el.parentElement; parent !== null; parent = parent.parentElement) {
      depth++;
    }
    if (depth > bestDepth) {
      best = el;
      bestDepth = depth;
    }
  }
  return best;
}

/** The text as the page shows it, when it differs from `wanted` only by case. */
function caseOnlyMatch(container: HTMLElement, wanted: string, scope?: string): string | undefined {
  const target = comparableText(wanted).toLowerCase();
  if (0 === target.length) {
    return undefined;
  }
  const memo = new Map<Element, boolean>();
  for (const el of elementsUnder(container)) {
    if (isIgnored(el)) {
      continue;
    }
    if (!pageContent(el, scope)) {
      continue;
    } // <title> text is not a page-shown casing
    const text = normaliseVisibleText(visibleTextOf(el, memo));
    const at = foldTypography(text).toLowerCase().indexOf(target);
    if (-1 !== at) {
      return text.slice(at, at + target.length);
    }
  }
  return undefined;
}

/** Fields that leave a query a pure text search; anything else names a kind of element too. */
const TEXT_ONLY_FIELDS: ReadonlySet<string> = new Set([
  'text',
  'matchCase',
  'scope',
  'by',
  'value',
]);

/** A query that asks only for text, which an element whose visible text holds it answers. */
function textOnly(query: ElementQuery): boolean {
  return (
    (query.by === undefined || QueryBy.TEXT === query.by) &&
    Object.keys(query).every((key) => TEXT_ONLY_FIELDS.has(key))
  );
}

/** The text this query searched for, in either spelling, or undefined when it searched by something else. */
function wantedTextOf(query: ElementQuery): string | undefined {
  if (query.text !== undefined) {
    return query.text;
  }
  return QueryBy.TEXT === query.by ? query.value : undefined;
}

/** How many near-miss names are worth offering. Beyond a few this is a snapshot, not a hint. */
const MAX_NAME_NEAR_MISSES = 5;

/**
 * The names this ROLE does carry that nearly matched the one asked for.
 *
 * "Nearly" in BOTH directions, because the two spellings are the same mistake: a query for "Mesh"
 * against a button reading "2 Mesh" (the asked-for name is contained), and a query for "2 Mesh"
 * against a button reading "Mesh" (the asked-for name contains it). Normalised and case-folded the
 * same way the exact matcher is, so this can never suggest something the exact match would have
 * found already.
 *
 * Scoped to the requested role on purpose. A link called "2 Mesh" is not a recovery for a BUTTON
 * called "Mesh": pointing at it would recommend acting on a different control, which is the failure
 * keeping the match exact was meant to avoid.
 */
function nameNearMisses(container: HTMLElement, query: ElementQuery): string[] {
  // BOTH spellings of the same query. `findIn` resolves `{ by: 'role', value, name }` and
  // `{ role, name }` through one function, and its comment says the two forms must not disagree
  // about what is findable -- but the hint read only the first, so the structured spelling missed
  // in silence while the by/value spelling explained itself. Same query, same page, two answers.
  const role = QueryBy.ROLE === query.by ? query.value : query.role;
  const wanted = query.name;
  if (role === undefined || wanted === undefined || 0 === wanted.length) {
    return [];
  }
  const target = comparableText(wanted).toLowerCase();
  if (0 === target.length) {
    return [];
  }
  const out: string[] = [];
  for (const el of elementsUnder(container)) {
    if (isIgnored(el) || getRole(el) !== role) {
      continue;
    }
    const name = normaliseVisibleText(getAccessibleName(el));
    if (0 === name.length) {
      continue;
    }
    const folded = foldTypography(name).toLowerCase();
    // Equality is impossible here — the exact query already missed — so this is strictly "close".
    if (!folded.includes(target) && !target.includes(folded)) {
      continue;
    }
    if (!out.includes(name)) {
      out.push(name);
    }
    if (out.length >= MAX_NAME_NEAR_MISSES) {
      break;
    }
  }
  return out;
}

/*
 * The targets on the page that are nearest to a query that matched nothing.
 *
 * An action that names a missing element is refused, and the agent then reads the page in a loop to
 * find what it meant. This list gives it the refs in the refusal, so the retry is one call. It is
 * advice only: nothing here selects, acts on or passes anything.
 */
/** How many targets the list holds. More than a few is a snapshot, not a hint. */
const MAX_NEAREST_TARGETS = 3;

/** The longest name a target carries. A longer name is cut and flagged `nameTruncated`. */
export const MAX_NEAREST_NAME = 60;

/** The character pairs of a string, padded with a space at each end so a one-letter name has one. */
function bigrams(value: string): Set<string> {
  const padded = ` ${value} `;
  const out = new Set<string>();
  for (let i = 0; i < padded.length - 1; i += 1) {
    out.add(padded.slice(i, i + 2));
  }
  return out;
}

/**
 * The similarity of two names, from 0 (no character pair in common) to 1 (the same pairs).
 *
 * The measure is the Sorensen-Dice coefficient on the sets of character bigrams, after case
 * folding. It scores a prefix ("Sav" to "Save"), a typo and a reordered word above an unrelated
 * name, and it gives 0 when the two names share no pair of letters.
 */
export function nameSimilarity(a: string, b: string): number {
  const left = bigrams(foldTypography(a).toLowerCase());
  const right = bigrams(foldTypography(b).toLowerCase());
  let shared = 0;
  for (const gram of left) {
    if (right.has(gram)) {
      shared += 1;
    }
  }
  return (2 * shared) / (left.size + right.size);
}

/** The role the query asked for, in either spelling. */
function askedRole(query: ElementQuery): string | undefined {
  return QueryBy.ROLE === query.by ? query.value : query.role;
}

/** The name or text the query asked for. For a role query, `value` is the role, so it is not a name. */
function askedName(query: ElementQuery): string {
  const value = QueryBy.ROLE === query.by ? undefined : query.value;
  const asked =
    query.name ??
    value ??
    query.text ??
    query.label ??
    query.placeholder ??
    query.testid ??
    query.alt;
  return asked === undefined ? '' : normaliseVisibleText(asked);
}

interface Scored {
  readonly el: Element;
  readonly role: string;
  readonly name: string;
  readonly roleMatch: boolean;
  readonly score: number;
}

/**
 * Up to three visible targets nearest to the query, ranked: the asked role first, then name
 * similarity, then document order. A target is a candidate when it has the asked role or a name
 * that shares at least one character pair with the asked name. A page with nothing like that gives
 * an empty list.
 */
export function nearestTargets(container: HTMLElement, query: ElementQuery): NearestTarget[] {
  const role = askedRole(query);
  const name = askedName(query);
  if (role === undefined && 0 === name.length) {
    return [];
  }
  const memo = new Map<Element, boolean>();
  const scored: Scored[] = [];
  for (const el of elementsUnder(container)) {
    const elRole = getRole(el);
    const roleMatch = role !== undefined && elRole === role;
    if (!roleMatch && !INTERACTIVE.has(elRole)) {
      continue;
    }
    if (isIgnored(el) || !isVisible(el, memo)) {
      continue;
    }
    const elName = normaliseVisibleText(getAccessibleName(el));
    if (0 === elName.length) {
      continue;
    }
    const score = 0 === name.length ? 0 : nameSimilarity(name, elName);
    if (!roleMatch && 0 === score) {
      continue;
    }
    scored.push({ el, role: elRole, name: elName, roleMatch, score });
  }
  // Array.prototype.sort is stable, so equal scores keep document order.
  scored.sort((a, b) => Number(b.roleMatch) - Number(a.roleMatch) || b.score - a.score);
  return scored.slice(0, MAX_NEAREST_TARGETS).map((c) => {
    const target: NearestTarget = {
      ref: refs.refFor(c.el),
      role: c.role,
      name: c.name.slice(0, MAX_NEAREST_NAME),
    };
    if (c.name.length > MAX_NEAREST_NAME) {
      target.nameTruncated = true;
    }
    return target;
  });
}

/**
 * For a missed TESTID query: the other test-id attribute (`data-test-subj`, `data-cy`, ...) that
 * carries the wanted value, if one does. The locator reads exactly one attribute, so a project that
 * marks controls differently sees "matched no element" on a button that is plainly there.
 */
function testidFoundUnder(container: HTMLElement, query: ElementQuery): string | undefined {
  if (QueryBy.TESTID !== query.by || undefined === query.value) {
    return undefined;
  }
  const configured = getTestIdAttr();
  for (const attr of [DEFAULT_TESTID_ATTR, ...ALTERNATIVE_TESTID_ATTRS]) {
    if (attr === configured) {
      continue;
    }
    const found = elementsUnder(container).some(
      (el) => el.getAttribute(attr) === query.value && !isIgnored(el),
    );
    if (found) {
      return attr;
    }
  }
  return undefined;
}

function textInAriaHidden(container: HTMLElement, wanted: string): boolean {
  let inAriaHidden = false;
  for (const el of elementsUnder(container)) {
    if (isIgnored(el)) {
      continue;
    }
    if (!isHiddenByAriaOnly(el)) {
      continue;
    }
    if (fuzzyVisibleText(el.textContent ?? '', wanted)) {
      inAriaHidden = true;
      break;
    }
  }
  if (!inAriaHidden) {
    return false;
  }
  const memo = new Map<Element, boolean>();
  for (const el of elementsUnder(container)) {
    if (isIgnored(el)) {
      continue;
    }
    if (!isRenderedOutsideAriaHidden(el)) {
      continue;
    }
    if (fuzzyVisibleText(visibleTextOf(el, memo), wanted)) {
      return false;
    }
  }
  return true;
}

/** Diagnostic hint for a zero-match query: what testids ARE present in the searched scope. */
function buildEmptyHint(
  query: ElementQuery,
  state?: ElementState,
  diagnose: boolean = true,
): QueryEmptyHint {
  const roots = hintRoots(query.scope);
  const present: string[] = [];
  const seen = new Set<string>();
  const sel = testIdSelector();
  for (const root of roots) {
    for (const el of root.querySelectorAll(sel)) {
      if (isIgnored(el) || !pageContent(el, query.scope)) {
        continue;
      }
      const id = readTestId(el);
      if (null !== id && id.length > 0 && !seen.has(id)) {
        seen.add(id);
        if (present.length < MAX_PRESENT_TESTIDS) {
          present.push(id);
        }
      }
    }
  }
  // DECLARED, not observed: see declaredTestids. Every present testid is also an observed one, so
  // the merged list would make this flag true for any page that has a testid at all.
  const registered = declaredTestids();
  const knownEmptyState = present.some((id) => registered.includes(id));
  const route = pageRoute(false);
  const hint: QueryEmptyHint = {
    route,
    presentTestids: present,
    // Present only when the cap cut something: the same convention as the query result's own
    // `total`/`truncated` pair, and for the same reason — a field on every result carries nothing.
    ...(seen.size > present.length ? { presentTestidsTotal: seen.size } : {}),
    presentRegions: buildPresentRegions(query),
    knownEmptyState,
  };
  // Only for a text search, and only when the string IS here — otherwise this is an ordinary miss
  // and the extra clause would lengthen every failure to say nothing.
  const wanted = wantedTextOf(query);
  if (wanted !== undefined) {
    const owner = firstIn(roots, (root) => splitTextOwner(root, wanted, query));
    if (owner !== undefined) {
      const described = describe(owner);
      const selector = stableSelectorFor(owner);
      hint.splitText = selector === undefined ? described : { ...described, selector };
    } else if (true === query.matchCase) {
      const shown = firstIn(roots, (root) => caseOnlyMatch(root, wanted, query.scope));
      if (shown !== undefined) {
        hint.caseMiss = shown;
      }
    }
  }
  // A text or name match hidden only by aria-hidden — drawn on screen but excluded from the
  // accessible tree. Only for visibility-related misses: a `state: 'checked'` miss on a visible
  // element should blame the state, not an unrelated aria-hidden twin (#1070). Gated on `diagnose`
  // because the scan walks every element in the container and interim poll checks never read it.
  if (
    diagnose &&
    wanted !== undefined &&
    hint.splitText === undefined &&
    (state === undefined || ElementState.VISIBLE === state || ElementState.IN_VIEWPORT === state)
  ) {
    if (roots.some((root) => textInAriaHidden(root, wanted))) {
      hint.ariaHiddenMatch = true;
    }
  }
  // An element query in state: 'visible' or state: 'inViewport' that missed because the matching
  // element is painted on screen but excluded from the accessible tree by aria-hidden (#1648).
  // For state: 'inViewport', only set the hint when the candidate is actually in the viewport —
  // an element that is both aria-hidden AND scrolled out of view failed for a different reason.
  if (
    diagnose &&
    (ElementState.VISIBLE === state || ElementState.IN_VIEWPORT === state) &&
    elementsMatching(query).some(
      (el) =>
        isHiddenByAriaOnly(el) &&
        isPainted(el) &&
        (ElementState.IN_VIEWPORT !== state || intersectsViewport(el)),
    )
  ) {
    hint.ariaHiddenState = true;
  }
  const near = firstListIn(roots, (root) => nameNearMisses(root, query));
  if (near.length > 0) {
    hint.nameNearMiss = near;
  }
  const elsewhere = firstIn(roots, (root) => testidFoundUnder(root, query));
  if (elsewhere !== undefined) {
    hint.testidFoundUnder = elsewhere;
  }
  // Gated on `diagnose` like the aria-hidden scan: it reads the name of every target on the page.
  const nearest = diagnose ? firstListIn(roots, (root) => nearestTargets(root, query)) : [];
  if (nearest.length > 0) {
    hint.nearest = nearest;
  }
  return hint;
}

/** Every element a query matches, in the order a `query` reports them. */
export function elementsMatching(query: ElementQuery): HTMLElement[] {
  return findCandidates(query).candidates;
}

/**
 * Resolve a query to descriptors for the `query` MCP tool.
 *
 * `count` is carried through deliberately: the server reports match totals from it rather than from
 * the array, because the array is capped in transit. Dropping it here silently puts the server back
 * to counting survivors and calling that the answer.
 */
export function runQuery(query: ElementQuery, limit?: number): QueryResult {
  const result = matchQuery(query, undefined, limit, false);
  const scopeFields = {
    ...(true === result.scopeMissing ? { scopeMissing: true as const } : {}),
    ...(result.scopeMatches === undefined ? {} : { scopeMatches: result.scopeMatches }),
  };
  return {
    elements: result.elements,
    count: result.count,
    ...(0 === result.elements.length ? { hint: result.hint ?? buildEmptyHint(query) } : {}),
    ...scopeFields,
  };
}
