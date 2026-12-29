import { type ComponentStateResult, type ElementQuery, type ElementState } from '@reticlehq/core';
import { setRedacting } from '../dom/redaction-state.js';
import {
  ANIMATION_TARGET_ARG,
  ComponentStateReason,
  HISTORY_DIRECTION_ARG,
  INSPECT_IN_VIEWPORT_FIELD,
  INSPECT_MEDIA_FIELD,
  INSPECT_REVEAL_ARG,
  MatchArg,
  MediaStateField,
  isDeployedHostname,
  ReticleCommand,
  SnapshotMode,
  SESSION_REF,
  TRANSPORT_LIMITS,
  parseElementQuery,
  selectPath,
  capDepth,
} from '@reticlehq/core/page';
import { ACT_SEQ_FIELD } from '@reticlehq/core/page';
import { currentAct } from '@/observers/act-seq.js';
import { buildSnapshot } from '@/dom/snapshot.js';
import { paintContextOf } from '@/dom/paint-context.js';
import { embeddedRootsUnder, matchQuery, runQuery } from '@/dom/query.js';
import { projectAttrs } from '@/dom/project-attrs.js';
import { executeAction, executeSequence, type ActionStep } from '@/actions/actions.js';
import { describe } from '@/dom/a11y.js';
import { documentHasSourceStamps, sourceFor, formatSource } from '@/dom/addressing/source.js';
import { themeReport } from '@/dom/theme.js';
import { refs } from '@/dom/addressing/refs.js';
import { editEpoch } from '@/edit-epoch.js';
import { isButton, isInput } from '@/dom/realm.js';
import { hitTestOccluder } from '@/dom/occlusion.js';
import { readStorage } from '@/observers/storage.js';
import { canvasAfterAct } from '@/observers/canvas.js';
import { captureDesktopWindow } from '@/dom/desktop-capture.js';
import { identifyComponent, readComponentState } from '@/registry/stores/adapters.js';
import { readStoresWithTruncation, readStoresRaw, storeNames } from '@/registry/stores.js';
import { sanitizeWithReport } from '@/security/serialization.js';
import { getCapabilities } from '@/registry/capabilities.js';
import { freezeClock, advanceClock, resetClock, isClockFrozen } from '@/timers/clock.js';
import { scrollContainer } from '@/actions/scroll.js';
import { moveThroughHistory } from './history-move.js';
import { isOffViewport, scrollIntoViewNow } from '@/actions/actions-dom.js';

export type CommandHandler = (args: Record<string, unknown>) => unknown;

/** Query param appended on a hard reload to bypass the browser cache. */
export const RELOAD_CACHE_BUST_PARAM = '_reticle_reload';

function str(value: unknown): string | undefined {
  return 'string' === typeof value ? value : undefined;
}

function num(value: unknown): number | undefined {
  return 'number' === typeof value ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return 'object' === typeof value && value !== null ? (value as Record<string, unknown>) : {};
}

/** The `match` query, checked without zod (#2369). A query the page cannot read throws its reason. */
function elementQueryOf(value: unknown): ElementQuery {
  const parsed = parseElementQuery(record(value));
  if (!parsed.ok) {
    throw new Error(`invalid query: ${parsed.error}`);
  }
  return parsed.value;
}

function sourceLocation(value: unknown): ElementQuery['source'] {
  if (typeof value !== 'object' || null === value) {
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj['file'] !== 'string' || typeof obj['line'] !== 'number') {
    return undefined;
  }
  return { file: obj['file'], line: obj['line'], column: num(obj['column']) };
}

function queryFromArgs(args: Record<string, unknown>): ElementQuery {
  return {
    by: str(args['by']) as ElementQuery['by'],
    value: str(args['value']),
    role: str(args['role']),
    name: str(args['name']),
    text: str(args['text']),
    label: str(args['label']),
    placeholder: str(args['placeholder']),
    testid: str(args['testid']),
    alt: str(args['alt']),
    component: str(args['component']),
    scope: str(args['scope']),
    // The THIRD allowlist a query input has to appear in — tool schema, server forward, and here.
    // `self` was in the first two and missing from this one, so a live call returned zero matches on
    // an element that was plainly on the page, with no error to explain it. Same shape as the
    // `attrs` drop below it.
    self: true === args['self'] ? true : undefined,
    attrs: Array.isArray(args['attrs'])
      ? args['attrs'].filter((a): a is string => 'string' === typeof a)
      : undefined,
    source: sourceLocation(args['source']),
  };
}

/** Why an element has no source: only this element has no stamp, or no element on the page has one. */
function sourceUnavailableReason(doc: Document): string {
  if (documentHasSourceStamps(doc)) {
    return 'This element has no source stamp. Others on the page do, so the stamping loader is running — the nearest stamped ancestor is out of range, or this element is rendered outside instrumented code.';
  }
  // A deployed site has no build here to add the plugin to. Say that once, with no remedy.
  if (isDeployedHostname(doc.location.hostname)) {
    return 'No element in this document carries a source stamp. This site is deployed, so it cannot be instrumented from here.';
  }
  return 'No element in this document carries a source stamp, so the stamping loader is not running: an older adapter, a bundler whose hook never ran, or a build the plugin was dropped from. Add @reticlehq/vite-plugin (or @reticlehq/babel-plugin) to the dev build and restart the dev server to get `file:line` back.';
}

/**
 * Playback state of a `<video>` or `<audio>`, or undefined for every other element.
 *
 * The DOM exposes it only while the media is loaded; the numbers an agent can see are the ones it
 * needs to tell "still playing", "paused at the end" and "buffered only this range" apart. A duration
 * of Infinity/NaN is metadata that has not loaded yet, and is reported as null rather than a value
 * a caller would read as fact.
 */
function mediaStateOf(el: Element): Record<string, unknown> | undefined {
  if ('video' !== el.localName && 'audio' !== el.localName) {
    return undefined;
  }
  const media = el as HTMLMediaElement;
  const seekable: Record<string, number>[] = [];
  for (let i = 0; i < media.seekable.length; i += 1) {
    seekable.push({
      [MediaStateField.START]: media.seekable.start(i),
      [MediaStateField.END]: media.seekable.end(i),
    });
  }
  return {
    [MediaStateField.CURRENT_TIME]: media.currentTime,
    [MediaStateField.DURATION]: Number.isFinite(media.duration) ? media.duration : null,
    [MediaStateField.PAUSED]: media.paused,
    [MediaStateField.SEEKABLE]: seekable,
  };
}

function inspect(ref: string, reveal = false): unknown {
  const el = refs.resolve(ref);
  // THROW, exactly as executeAction does. Returning an error payload made it a SUCCESSFUL command
  // result, which the server then handed to reticle_inspect's outputSchema (ref/role/name/states/
  // visible all required) — so the MCP layer answered -32602 Output validation error for the most
  // ordinary thing that follows a click. The wording matches actions.ts because the server's
  // recovery table keys off /no longer resolves to an element/ to attach the stale-ref recovery.
  if (null === el) {
    throw new Error(editEpoch.staleRefMessage(ref));
  }
  // `reveal` is the real-input path asking for a box it can aim at (#1711): a real pointer sent to
  // an off-viewport box lands on nothing. Same scroll as the synthetic click. Never without the ask:
  // an inspect is otherwise a read, and a read must not move the page.
  const scrolledIntoView =
    reveal &&
    'function' === typeof el.scrollIntoView &&
    isOffViewport(el, el.getBoundingClientRect());
  if (scrolledIntoView) {
    scrollIntoViewNow(el, { block: 'center', inline: 'center' });
  }
  const rect = el.getBoundingClientRect();
  const component = identifyComponent(el);
  const view = el.ownerDocument.defaultView;
  const cs = view !== null ? view.getComputedStyle(el) : null;
  // Computed style the a11y tree is blind to — `cursor` (does it look interactive?), display/
  // visibility, and color/opacity — so a UI bug that leaves the element "present but unusable"
  // (dead cursor, invisible, recolored) is observable in one inspect call.
  const styles =
    cs !== null
      ? {
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          opacity: cs.opacity,
          cursor: cs.cursor,
          display: cs.display,
          visibility: cs.visibility,
        }
      : null;
  // `describe()` carries the CHEAP source (the nearest babel-stamped ancestor), because it runs per
  // element on paths that describe hundreds at once. inspect is a single-element path, so it takes
  // the adapter's answer first — the component that actually RENDERED this element, not the nearest
  // stamped host. `act` already did this; inspect did not, so the two tools disagreed about the same
  // ref and inspect — the tool you reach for to ask where something lives — was the one saying null.
  const source = formatSource(sourceFor(el, component?.source));
  // Say WHY the source is missing rather than omitting the field and leaving the caller to guess.
  // No stamp anywhere in the document is decisive: the loader is not running, so no element will
  // have one this session, and the fix is a build-config change rather than anything about this
  // element. Only computed when `source` is already absent, so the ordinary path pays nothing.
  const sourceUnavailable =
    source !== undefined ? undefined : sourceUnavailableReason(el.ownerDocument);
  /*
   * Both axes, because the X one is where the most common visual defect on the web hides.
   *
   * This reported Y only, so a scrolling panel was diagnosable and a clipped label was not:
   * `text-overflow: ellipsis` is the one CSS property whose entire job is to hide the evidence that
   * content did not fit. `scrollWidth > clientWidth` is that evidence, and it is a number.
   *
   * It is also the answer to "the source already says `truncate`". That class is a request to clip
   * IF the content overflows; whether it DID depends on the rendered string, the font that actually
   * loaded, the width the flex parent granted and the user's zoom — none of which are in the source.
   * The class proves clipping was permitted. Only this proves it happened.
   */
  const scroll = {
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    overflowY: cs?.overflowY ?? 'visible',
    scrollLeft: el.scrollLeft,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    overflowX: cs?.overflowX ?? 'visible',
  };
  /*
   * What an ANCESTOR is doing to this element's pixels.
   *
   * Omitted when nothing is, so a clean element costs nothing — and present, it is the difference
   * between "21,393 pixels changed" and "#wrap applies filter: hue-rotate(90deg)". The second is
   * something an agent can act on; the first is something it has to guess about.
   */
  const paintContext = paintContextOf(el);
  // Playback state is meaningful only for media; every other element omits the field entirely.
  const mediaState = mediaStateOf(el);
  return {
    ...describe(el),
    ...(source !== undefined ? { source } : {}),
    ...(paintContext.length > 0 ? { paintContext } : {}),
    ...(sourceUnavailable !== undefined ? { sourceUnavailable } : {}),
    tag: el.tagName.toLowerCase(),
    href: el.getAttribute('href') ?? undefined,
    ...('img' === el.localName ? projectAttrs(el, ['src']) : {}),
    formAction:
      isButton(el) || isInput(el) ? (el.form?.getAttribute('action') ?? undefined) : undefined,
    formText: isButton(el) || isInput(el) ? (el.form?.textContent ?? undefined) : undefined,
    box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    ...(scrolledIntoView ? { scrolledIntoView: true } : {}),
    // Measured after the scroll, and only when asked: the real-input path reads it (#1711).
    ...(reveal ? { [INSPECT_IN_VIEWPORT_FIELD]: !isOffViewport(el, rect) } : {}),
    // True when another element sits over this one's center point — the click would hit the overlay,
    // not this control (a z-index/overlay bug the DOM tree cannot show).
    occluded: isOccluded(el, rect),
    styles,
    scroll,
    ...(mediaState === undefined ? {} : { [INSPECT_MEDIA_FIELD]: mediaState }),
    // Theme compliance vs the app's design tokens (off-theme colors a DOM tool can't judge).
    theme: cs !== null ? themeReport(cs) : null,
    component,
  };
}

/** Whether a NON-Reticle element covers this one's center point (a transparent overlay / z-index bug). */
function isOccluded(el: Element, rect: DOMRect): boolean {
  return hitTestOccluder(el, rect) !== null;
}

/** Narrowing guard: an adapter returned a ComponentStateResult (has a boolean `ok`). */
function isComponentStateResult(value: unknown): value is ComponentStateResult {
  return (
    'object' === typeof value && value !== null && 'ok' in value && 'boolean' === typeof value.ok
  );
}

const COMPONENT_UNAVAILABLE: ComponentStateResult = {
  ok: false,
  reason: ComponentStateReason.UNAVAILABLE,
};

/**
 * Stores are the reliable path. The `ref` component read is bounded: a stale ref, no
 * adapter, or an adapter returning a non-conforming value all collapse to a structured
 * `{ ok: false, reason }` — never a raw (possibly circular) object that could hang serialization.
 *
 * `path`/`depth` are applied HERE, in the page, BEFORE the value crosses the transport — so a scoped
 * read of a huge store (e.g. `deployments.0.status` on a 500-row store) returns only the small
 * sub-tree and is never truncated. (Previously selection ran server-side, AFTER the whole store had
 * already been size-capped in transit, which silently lost any field after a large array.)
 */
function readState(
  ref: string | undefined,
  store: string | undefined,
  path: string | undefined,
  depth: number | undefined,
): unknown {
  const names = storeNames();

  // Scoped read: walk `path` into the RAW (uncapped) store, then sanitize only the selected sub-tree.
  // Selecting before the transport cap is what lets a deep/large path (row 250 of a 500-row array)
  // resolve — capping first would truncate the store before selection ever reached the row.
  if (path !== undefined || depth !== undefined) {
    const rawStores = readStoresRaw(store);
    if (store !== undefined && !Object.hasOwn(rawStores, store)) {
      return { store, path, found: false, value: null, storeNames: names };
    }
    const base = store !== undefined ? rawStores[store] : { stores: rawStores, storeNames: names };
    const selection = path !== undefined ? selectPath(base, path) : { found: true, value: base };
    const selected =
      selection.found && depth !== undefined ? capDepth(selection.value, depth) : selection.value;
    const projected = sanitizeWithReport(selected);
    return {
      store,
      path,
      found: selection.found,
      value: projected.value,
      // Even a SCOPED read can hit the caps when the selected sub-tree is itself large; saying so is
      // what keeps "the list is short" distinguishable from "I shortened the list".
      ...(projected.truncation === undefined ? {} : { truncation: projected.truncation }),
      ...('availableKeys' in selection ? { availableKeys: selection.availableKeys } : {}),
      // How many keys there REALLY were, when the near-miss list is a sample. Without it, 50 names
      // and no marker reads as "the key you asked for does not exist" — the strongest negative
      // signal there is, and a false one when the key is simply number 51.
      ...('totalKeys' in selection ? { totalKeys: selection.totalKeys } : {}),
      storeNames: names,
    };
  }

  const { stores, truncation } = readStoresWithTruncation(store);
  const result: {
    stores: Record<string, unknown>;
    storeNames: string[];
    component?: ComponentStateResult;
    truncation?: Record<string, unknown>;
  } = {
    stores,
    storeNames: names,
  };
  // The whole-store read is where a large store silently became a small one. Present only when a cap
  // actually fired, so an intact read is unchanged and the field's presence is the warning.
  if (truncation !== undefined) {
    result.truncation = truncation;
  }
  if (ref !== undefined && ref.length > 0) {
    const el = refs.resolve(ref);
    if (null === el) {
      result.component = COMPONENT_UNAVAILABLE;
    } else {
      const state = readComponentState(el);
      result.component = isComponentStateResult(state) ? state : COMPONENT_UNAVAILABLE;
    }
  }
  return result;
}

/**
 * Every animation, and WHICH element it drives.
 *
 * `a.effect` must be read for its `target`, not only for `getTiming()`: a page with nine concurrent
 * animations otherwise returns nine indistinguishable `{playState, currentTime, duration}` rows, and
 * the question this tool answers is "is THAT thing still animating".
 *
 * `describe()` is reused rather than inventing a target shape: it is what `reticle_query` returns, so
 * the descriptor carries a `ref` the agent can pass straight to `reticle_act`.
 */
function animationName(animation: Animation): string | undefined {
  const fields = animation as { animationName?: unknown; transitionProperty?: unknown };
  const name = str(fields.animationName);
  if (name !== undefined && name.length > 0) {
    return name;
  }
  const transition = str(fields.transitionProperty);
  return transition !== undefined && transition.length > 0 ? transition : undefined;
}

interface AnimationTargetFilter {
  report: {
    target: string;
    matched: boolean;
    refs: string[];
    count: number;
    invalid?: boolean;
    truncated?: boolean;
  };
  matches(target: Element | null): boolean;
}

function resolveAnimationTarget(target: string | undefined): AnimationTargetFilter | undefined {
  if (target === undefined) {
    return undefined;
  }
  const byRef = refs.resolve(target);
  if (byRef !== null) {
    const ref = refs.refFor(byRef);
    return {
      report: { target, matched: true, refs: [ref], count: 1 },
      matches: (animationTarget: Element | null): boolean =>
        animationTarget !== null && refs.refFor(animationTarget) === ref,
    };
  }
  if (SESSION_REF.test(target)) {
    return {
      report: { target, matched: false, refs: [], count: 0 },
      matches: (): boolean => false,
    };
  }
  let elements: Element[];
  try {
    const roots: ParentNode[] = [document];
    const container = document.body ?? document.documentElement;
    if (container !== null) {
      roots.push(...embeddedRootsUnder(container));
    }
    const seen = new Set<Element>();
    elements = [];
    for (const root of roots) {
      for (const el of root.querySelectorAll<Element>(target)) {
        if (seen.has(el)) {
          continue;
        }
        seen.add(el);
        elements.push(el);
      }
    }
  } catch {
    return {
      report: { target, matched: false, refs: [], count: 0, invalid: true },
      matches: (): boolean => false,
    };
  }
  const allRefs = new Set(elements.map((el) => refs.refFor(el)));
  const refsInReport = Array.from(allRefs).slice(0, TRANSPORT_LIMITS.MAX_COLLECTION_ITEMS);
  return {
    report: {
      target,
      matched: elements.length > 0,
      refs: refsInReport,
      count: elements.length,
      ...(allRefs.size > refsInReport.length ? { truncated: true } : {}),
    },
    matches: (animationTarget: Element | null): boolean =>
      animationTarget !== null && allRefs.has(refs.refFor(animationTarget)),
  };
}

function listAnimations(args: Record<string, unknown> = {}): unknown {
  const doc = document as Document & { getAnimations?: () => Animation[] };
  const targetFilter = resolveAnimationTarget(str(args[ANIMATION_TARGET_ARG]));
  if (typeof doc.getAnimations !== 'function') {
    return {
      animations: [],
      ...(targetFilter === undefined ? {} : { target: targetFilter.report }),
    };
  }
  const animations = doc.getAnimations().map((a) => {
    const effect = a.effect;
    const timing = effect?.getTiming();
    // A KeyframeEffect's target is legitimately nullable, and only KeyframeEffect has one at all.
    // `null` is reported explicitly: omitting the key would make "this animation has no element"
    // indistinguishable from "this animation was not inspected".
    const target = (effect as KeyframeEffect | null)?.target ?? null;
    const name = animationName(a);
    return {
      ...(name === undefined ? {} : { name }),
      playState: a.playState,
      currentTime: a.currentTime,
      duration: timing?.duration,
      target: null === target ? null : describe(target),
      ...(targetFilter === undefined ? {} : { targetMatches: targetFilter.matches(target) }),
    };
  });
  return {
    animations,
    ...(targetFilter === undefined ? {} : { target: targetFilter.report }),
  };
}

export function resolveNavigationUrl(rawUrl: string, baseUrl: string): string | null {
  if (0 === rawUrl.length || rawUrl.length > TRANSPORT_LIMITS.MAX_URL_LENGTH) {
    return null;
  }
  try {
    const url = new URL(rawUrl, baseUrl);
    return 'http:' === url.protocol || 'https:' === url.protocol ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Map browser command names to handlers. Used by the transport on each COMMAND. */
export function createCommandRegistry(): Map<string, CommandHandler> {
  const reg = new Map<string, CommandHandler>();
  reg.set(ReticleCommand.SNAPSHOT, (args) =>
    buildSnapshot({
      scope: str(args['scope']),
      mode: (str(args['mode']) as SnapshotMode | undefined) ?? SnapshotMode.FULL,
      // Only the completion re-read sets this: it re-reads a branch the truncated walk stopped
      // BEFORE emitting, so that branch's own line has to come back with its descendants.
      includeRoot: true === args['includeRoot'],
      // A harness building a map of the app asks for each control's test id (`SnapshotOptions.ids`).
      ids: true === args['ids'],
      // And a harness looking for what a person would see broken asks for the layout audit.
      audit: true === args['audit'],
      // `look { action: "page", limit }`: at most this many elements, never more than the walk's cap.
      maxNodes: num(args['maxNodes']),
      // And a grader comparing two builds of a chart asks for each chart's plotted shapes.
      charts: true === args['charts'],
    }),
  );
  reg.set(ReticleCommand.QUERY, (args) => {
    const limit = args['limit'];
    return runQuery(queryFromArgs(args), 'number' === typeof limit ? limit : undefined);
  });
  reg.set(ReticleCommand.MATCH, (args) =>
    matchQuery(
      elementQueryOf(args['query']),
      str(args['state']) as ElementState | undefined,
      undefined,
      undefined,
      true === args['diagnose'],
      true === args[MatchArg.FULL_TEXT],
      true === args[MatchArg.GEOMETRY] || args[MatchArg.OVERLAPS_QUERY] !== undefined
        ? {
            ...(args[MatchArg.OVERLAPS_QUERY] === undefined
              ? {}
              : { overlaps: elementQueryOf(args[MatchArg.OVERLAPS_QUERY]) }),
          }
        : undefined,
      true === args[MatchArg.OUTSIDE_VIRTUALIZED],
    ),
  );
  // Each act ends with a canvas sample, before it answers, so the frame it drew is tied to it.
  // The act's number goes back with its result: the server keeps it per step, and the engine groups
  // the step's writes by the same number, stamped on each request when it was sent (#2818).
  reg.set(ReticleCommand.ACT, async (args) => {
    const action = str(args['action']) ?? '';
    const result = await executeAction(str(args['ref']) ?? '', action, record(args['args']));
    canvasAfterAct();
    return { ...result, [ACT_SEQ_FIELD]: currentAct() };
  });
  reg.set(ReticleCommand.ACT_SEQUENCE, async (args) => {
    const result = await executeSequence(
      (Array.isArray(args['steps']) ? args['steps'] : []) as ActionStep[],
    );
    canvasAfterAct();
    return result;
  });
  reg.set(ReticleCommand.INSPECT, (args) =>
    inspect(str(args['ref']) ?? '', true === args[INSPECT_REVEAL_ARG]),
  );
  reg.set(ReticleCommand.ANIMATIONS, (args) => listAnimations(args));
  reg.set(ReticleCommand.CLOCK, (args) => {
    if (true === args['reset']) {
      resetClock();
    } else {
      if (true === args['freeze']) {
        freezeClock();
      }
      const adv = args['advanceMs'];
      if ('number' === typeof adv) {
        advanceClock(adv);
      }
    }
    return { frozen: isClockFrozen() };
  });
  reg.set(ReticleCommand.STATE_READ, (args) =>
    readState(str(args['ref']), str(args['store']), str(args['path']), num(args['depth'])),
  );
  reg.set(ReticleCommand.STORAGE_READ, (args) => readStorage(str(args['area'])));
  reg.set(ReticleCommand.CAPABILITIES, () => getCapabilities());
  reg.set(ReticleCommand.CAPTURE, (args) => captureDesktopWindow(true === args['fullPage']));
  // Lazy: the renderer is downloaded the first time a step screenshot is drawn in-page, never on load.
  reg.set(ReticleCommand.RENDER, () => import('../dom/render-page.js').then((m) => m.renderPage()));
  // Lazy for the same reason: only a recorded run blurs, and most pages are never recorded.
  reg.set(ReticleCommand.SCREEN_REDACT, (args) =>
    import('../dom/screen-redaction.js').then((m) => {
      const counts = m.screenRedact(args);
      setRedacting(true === args['on']);
      return counts;
    }),
  );
  reg.set(ReticleCommand.SCROLL, (args) => {
    const dy = args['dy'];
    const fraction = args['fraction'];
    return scrollContainer(
      str(args['ref']),
      'number' === typeof dy ? dy : undefined,
      'number' === typeof fraction ? fraction : undefined,
    );
  });
  reg.set(ReticleCommand.NAVIGATE, (args) => {
    const rawUrl = str(args['url']);
    if (rawUrl === undefined || 0 === rawUrl.length) {
      return { ok: false, reason: 'url required' };
    }
    const url = resolveNavigationUrl(rawUrl, window.location.href);
    if (null === url) {
      return { ok: false, reason: 'only http(s) navigation is allowed' };
    }
    window.location.assign(url);
    return { ok: true, url };
  });
  reg.set(ReticleCommand.HISTORY, (args) => moveThroughHistory(args[HISTORY_DIRECTION_ARG]));
  reg.set(ReticleCommand.REFRESH, (args) => {
    if (true === args['hard']) {
      // Hard reload: navigate to self with a cache-busting param then replace history.
      const url = new URL(window.location.href);
      url.searchParams.set(RELOAD_CACHE_BUST_PARAM, String(Date.now()));
      window.location.replace(url.toString());
    } else {
      window.location.reload();
    }
    return { ok: true };
  });
  return reg;
}
