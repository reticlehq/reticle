/**
 * Blind-spot register — the never-silent statement of what the layer CANNOT see. Closed shadow roots,
 * cross-origin iframes, and virtualized-unmounted rows are documented limits; a result that touched one
 * says so (`coverage: partial — 2 cross-origin frames unobserved`) instead of implying it saw everything.
 * Pure formatting over the counted blind spots the observers report.
 */

// The kind enum lives in core (it crosses the wire in a BLIND_SPOT event); re-exported here for the
// honesty-side callers.
export { BlindSpotKind } from '@reticlehq/core';
import { readStateRender, StateRender } from '../disagreement/contradictions.js';
import type { ContradictionOptions } from '../disagreement/contradiction-types.js';
import { ELEMENT_STATE_ASSERTION } from '@/question/predicate/predicate-eval-kit.js';
import {
  COUNTED_STATE,
  CountFact,
  countAllowsNone,
  countBounds,
} from '@/question/predicate/predicate-count.js';
import {
  BlindSpotKind,
  ChannelId,
  EventType,
  PredicateKind,
  QueryBy,
  ReticleEnv,
  TRANSPORT_LIMITS,
  asString,
  channelsReadBy,
  isDesktopBlindSpot,
  realmOf,
  type ElementCount,
  type Predicate,
  type ReticleEvent,
} from '@reticlehq/core';

interface BlindSpot {
  kind: BlindSpotKind;
  count: number;
}

/**
 * Whether the observation window saw everything it was asked about.
 *
 * NOT core's VerdictStatus, which happens to spell one of its values 'partial' too: that one grades
 * a verification RUN (some flows passed, some failed), this one grades what could be OBSERVED. Two
 * meanings behind one string is exactly how a comparison ends up reading the wrong field, so they
 * stay separate vocabularies.
 */
export const Coverage = {
  FULL: 'full',
  PARTIAL: 'partial',
} as const;
export type Coverage = (typeof Coverage)[keyof typeof Coverage];

interface CoverageStatement {
  coverage: Coverage;
  /** Present only when partial — the human/agent-legible list of what went unobserved. */
  note?: string;
  spots: BlindSpot[];
}

const LABEL: Record<BlindSpotKind, (n: number) => string> = {
  [BlindSpotKind.CLOSED_SHADOW_ROOT]: (n) =>
    `${String(n)} closed shadow root${1 === n ? '' : 's'} unobserved`,
  [BlindSpotKind.CROSS_ORIGIN_IFRAME]: (n) =>
    `${String(n)} cross-origin frame${1 === n ? '' : 's'} unobserved`,
  // The DOM of these frames IS observed; only their network is not. Saying so precisely matters — a
  // flat "unobserved" would discard a real capability and push agents back to guessing.
  [BlindSpotKind.UNINSTRUMENTED_FRAME]: (n) =>
    `${String(n)} same-origin frame${1 === n ? '' : 's'} observed for DOM but not network — requests they make are invisible`,
  [BlindSpotKind.VIRTUALIZED_UNMOUNTED]: (n) =>
    `${String(n)} virtualized unmounted row${1 === n ? '' : 's'} unobserved`,
  // Not "some rows we could not see" — the events never reached the observer, so this window is a
  // SAMPLE of what the app did. Phrased as a caveat on what the whole result MEANS.
  // Names a NUMBER, not a variable. "Raise it for a busy app" leaves the reader to invent a value,
  // and the one who reported this had to guess before finding one that worked. The default was
  // raised in the same change, so a page still hitting the cap after that is genuinely unusual and
  // deserves a concrete next value rather than an adjective.
  [BlindSpotKind.RATE_LIMITED]: (n) =>
    `${String(n)} event${1 === n ? '' : 's'} dropped by the bridge rate cap, so this window is SAMPLED. Set ${ReticleEnv.MAX_MESSAGES_PER_SECOND}=${String(TRANSPORT_LIMITS.MAX_MESSAGES_PER_SECOND * 5)} and restart the daemon, then re-run this drive`,
  // Not a count of things — a single fact about the page. Phrased so the coverage line reads as a
  // caveat on what the network view MEANS, not as a tally.
  // A count of unverifiable ACTIONS, not of things we failed to look at. The distinction matters:
  // nothing here was missed, there was simply never a verdict to observe, and no amount of extra
  // instrumentation would produce one.
  [BlindSpotKind.VERDICTLESS_SEND]: (n) =>
    `${String(n)} one-way IPC send${1 === n ? '' : 's'} dispatched with NO verdict — the renderer never learns whether the main process handled ${1 === n ? 'it' : 'them'}, so this cannot be confirmed from the page`,
  // Not a tally — a fact about the app's wiring, phrased as what the EMPTY state channel means. An
  // agent reading `stateDiffs: []` otherwise reads "the app changed no state", which is a claim
  // nothing here can support. Names the one-line fix, because the reader is the one who can apply it.
  [BlindSpotKind.UNWATCHED_STATE]: () =>
    "no subscribable store is registered, so NO state change is observed — an empty stateDiffs here means unwatched, not unchanged (import { registerStore } from '@reticlehq/browser' and call registerStore(name, store) with a subscribable store; for component-local React state, import { useReticleStore } from '@reticlehq/react/store' and call useReticleStore(name, value), or inspect it with reticle_look { action: 'state', ref: '...' })",
  [BlindSpotKind.WRAPPED_NETWORK]: () =>
    'fetch was already wrapped before Reticle, so recorded requests may differ from what was sent',
  // A fact about the app's wiring, not a tally. Says what a network view WITHOUT ipc:// records
  // MEANS, because that state here is indistinguishable from "this app made no backend calls" —
  // and that reading is the false green: every IPC call went unseen and every `assert { net }` over
  // them is vacuous. Document-initiated loads ARE seen since subresource observation (#447), so
  // the note names the missing half instead of claiming the whole view is blind.
  // A fact about one act window, phrased as what an absent render MEANS there: the store moved, no
  // DOM node did, and a canvas could hold the render in pixels the digest did not see change.
  [BlindSpotKind.CANVAS_PAINT_UNOBSERVED]: (n) =>
    `canvas paint not observed: the store changed and no DOM node did, and ${String(n)} canvas${1 === n ? '' : 'es'} on screen showed no change the digest could see, so state-vs-render was not judged`,
  [BlindSpotKind.UNOBSERVED_IPC]: () =>
    "this Electron renderer has no Reticle preload, so NO ipcRenderer.invoke is observed; document-initiated loads may still appear, so a view with no ipc:// records means unseen IPC, not none (add require('@reticlehq/electron/preload') to your preload)",
};

/**
 * Blind spots that IMPEACH the capture, as opposed to bounding what it covers.
 *
 * The distinction decides whether a verdict is downgraded to UNKNOWN or merely carries a caveat, and
 * conflating them breaks the tool in one direction or the other:
 *
 *  - **Impeaching**: events were DROPPED, so the window itself is a sample and any claim over it may
 *    be a false negative. Nothing observed can be trusted to be complete.
 *  - **Bounding**: a region is structurally unobservable — a cross-origin frame, a closed shadow
 *    root, the 9,970 virtualized rows that were never rendered. What WAS observed is completely and
 *    correctly observed; there is simply a boundary, and it is usually permanent.
 *
 * Treating the second kind as impeaching made every verdict on any virtualized list UNKNOWN — which
 * is most data-heavy software, permanently. A tool that answers "unknown" to everything is as
 * useless as one that answers "yes" to everything, and it is the same failure: a verdict that does
 * not depend on the evidence.
 */
export function impeachesCapture(kind: BlindSpotKind): boolean {
  return kind === BlindSpotKind.RATE_LIMITED;
}

/**
 * Bridge sampling that happened in the session but not in the window being judged (#1414). The
 * window's own label says "this window is SAMPLED" and asks for a re-run, which is false here: the
 * verdict's capture is whole, and repeating the drive would only repeat a clean check.
 */
const RATE_LIMITED_ELSEWHERE = (n: number): string =>
  `${String(n)} event${1 === n ? '' : 's'} dropped by the bridge rate cap earlier in this session, none in this window, so this result's capture is complete`;

/**
 * Compose the coverage statement. `full` (no note) when nothing was unobserved.
 *
 * `windowSpots`, when given, are the same spots counted over the judged window only. An impeaching
 * kind is then labelled by what the WINDOW saw: its window count when it dropped events there, and
 * as an earlier-in-the-session fact when it did not. Bounding kinds are standing facts of the page
 * and keep their session-wide label.
 */
/**
 * The unwatched-state label on a deployed site. The absence stands, so coverage stays partial.
 * The remedy is dropped: nobody here can edit that site.
 */
const UNWATCHED_STATE_DEPLOYED =
  'no subscribable store is registered, so NO state change is observed — an empty stateDiffs here means unwatched, not unchanged';

export function buildCoverageStatement(
  spots: readonly BlindSpot[],
  windowSpots?: readonly BlindSpot[],
  options?: { deployedOrigin?: boolean },
): CoverageStatement {
  const present = spots.filter((s) => s.count > 0);
  if (0 === present.length) {
    return { coverage: Coverage.FULL, spots: [] };
  }
  // Each label carries its own ending. Appending a blanket " unobserved" here produced
  // "...may differ from what was sent unobserved" for the wrapped-network caveat, which is a
  // sentence rather than a count — and the same dangle appeared the moment a second prose-shaped
  // spot (rate-limited sampling) was added.
  // A kind this daemon does not know about still has to READ as a blind spot. An SDK newer than the
  // daemon can report one, and `LABEL[kind](count)` threw a TypeError on the verdict path when it
  // did — turning "there is something I could not see" into a crashed assert, which is worse than
  // either the caveat or the silence. Unknown kinds degrade to their own name.
  const known = (s: BlindSpot): string => {
    if (true === options?.deployedOrigin && BlindSpotKind.UNWATCHED_STATE === s.kind) {
      return UNWATCHED_STATE_DEPLOYED;
    }
    return 'function' === typeof LABEL[s.kind]
      ? LABEL[s.kind](s.count)
      : `${s.kind} (${String(s.count)})`;
  };
  const label = (s: BlindSpot): string => {
    if (windowSpots === undefined || !impeachesCapture(s.kind)) {
      return known(s);
    }
    const inWindow = windowSpots.find((w) => w.kind === s.kind)?.count ?? 0;
    return 0 < inWindow
      ? known({ kind: s.kind, count: inWindow })
      : RATE_LIMITED_ELSEWHERE(s.count);
  };
  const note = `${Coverage.PARTIAL} — ${present.map(label).join(', ')}`;
  return { coverage: Coverage.PARTIAL, note, spots: present };
}

/**
 * Reduce a window's BLIND_SPOT events to one spot per kind — the LATEST reported count wins (the sensor
 * emits only on change, so the last value is the live count). This is how a result's coverage is derived
 * from what the SDK observed during the action, with no extra round-trip.
 */
export function blindSpotsFromEvents(events: readonly ReticleEvent[]): BlindSpot[] {
  const latest = new Map<BlindSpotKind, number>();
  for (const e of events) {
    if (e.type !== EventType.BLIND_SPOT) {
      continue;
    }
    const kind = e.data['kind'];
    const count = e.data['count'];
    if ('string' === typeof kind && 'number' === typeof count) {
      latest.set(kind as BlindSpotKind, count);
    }
  }
  return [...latest].map(([kind, count]) => ({ kind, count }));
}

/**
 * Drop Electron-only coverage rows unless this session is actually an Electron renderer.
 *
 * The kinds live in the same vocabulary as "no store registered", so listing whatever is present
 * reported a Vite + React tab as an un-instrumented Electron renderer. The session already knows
 * the runtime (PAGE_HEALTH). Unknown runtime (older SDK) keeps the rows — dropping them would hide
 * a real missing-preload warning.
 */
export function spotsForRuntime(
  spots: readonly BlindSpot[],
  runtime: string | undefined,
): BlindSpot[] {
  // Unknown runtime keeps the rows, deliberately and separately from the table below: an older SDK
  // sends none, and dropping a real missing-preload warning is worse than showing one that does not
  // apply. The table answers "does this realm raise these", not "should silence be treated as no".
  if (runtime === undefined) {
    return [...spots];
  }
  if (realmOf(runtime).ownsCoverageKinds) {
    return [...spots];
  }
  return spots.filter((spot) => !isDesktopBlindSpot(spot.kind));
}

/**
 * Blind spots from the session's remembered LEVEL state rather than from a window of events.
 *
 * The SDK emits BLIND_SPOT only when the count changes, so a page that mounted cross-origin frames at
 * load announces them once and is silent thereafter. Deriving coverage from one act's window then
 * reports "full" for a page a third of which is unobservable — and the act tool's own description
 * tells harnesses to gate on that block. Ask the session what is true now instead of inferring it
 * from what happened to be said recently.
 *
 * `runtime` gates Electron-only kinds (see `spotsForRuntime`) so a web session cannot inherit them
 * from the coverage vocabulary.
 */
export function blindSpotsFromState(
  state: Readonly<Record<string, number>>,
  runtime?: string,
): BlindSpot[] {
  const spots = Object.entries(state).map(([kind, count]) => ({
    kind: kind as BlindSpotKind,
    count,
  }));
  return spotsForRuntime(spots, runtime);
}

/**
 * Events lost in transport inside this window, or 0: the BROWSER's own transport queue threw them
 * away, or the daemon dropped a frame from a live session that it could not read (#1413).
 *
 * `RATE_LIMITED` — the BRIDGE sampling because events arrived faster than its per-second cap — is
 * already the one blind spot that `impeachesCapture`, on the reasoning that a green over a window
 * you did not fully see "would only describe what was observed". `TRANSPORT_OVERFLOW` is the exact
 * same loss on the other side of the wire, and it was read in journal rollups and NOWHERE on the
 * verdict path. So the identical condition downgraded a verdict from one side of the socket and was
 * invisible from the other: a window that dropped 34 events graded `proved`, in a sentence whose own
 * words were "over a clean capture".
 *
 * `TRUNCATED` is deliberately NOT counted. It names the channel it capped (a DOM-mutation flood on
 * any busy page) and is routine churn; treating it as lost evidence would caveat every verdict on
 * every real app, and a caveat that is always present is one nobody reads. TRANSPORT_OVERFLOW is the
 * honest "arbitrary events are gone" marker — it cannot say which.
 */
function droppedByTransport(events: readonly ReticleEvent[]): number {
  let dropped = 0;
  for (const e of events) {
    if (e.type !== EventType.TRANSPORT_OVERFLOW) {
      continue;
    }
    const n = e.data['dropped'];
    dropped += 'number' === typeof n ? n : 0;
  }
  return dropped;
}

/**
 * The narrow slice of a predicate the absence-blind-spot check needs.
 *
 * Kept minimal to avoid pulling the full Predicate type (and its transitive deps) into the
 * honesty module. Anything that quacks like this works.
 */
interface AbsencePredicate {
  kind: string;
  absent?: boolean;
  state?: string | undefined;
  query?: {
    scope?: unknown;
    self?: boolean | undefined;
    role?: string | undefined;
    name?: string | undefined;
    by?: string | undefined;
    value?: string | undefined;
    testid?: string | undefined;
    text?: string | undefined;
    label?: string | undefined;
    placeholder?: string | undefined;
    alt?: string | undefined;
    source?: unknown;
  };
  predicate?: AbsencePredicate;
}

/**
 * Does this query name a specific control rather than a bare role or an empty query?
 *
 * A bare `{ role: "checkbox" }` asks about every checkbox on the page, including any inside
 * unmounted virtual rows. A query with a testid, name, text, label, placeholder, alt, source, or
 * explicit self selector targets a specific control (#2298).
 */
function namesSpecificElement(query: AbsencePredicate['query']): boolean {
  if (undefined === query) {
    return false;
  }
  if (
    undefined !== query.testid ||
    undefined !== query.name ||
    undefined !== query.text ||
    undefined !== query.label ||
    undefined !== query.placeholder ||
    undefined !== query.alt ||
    undefined !== query.source ||
    true === query.self
  ) {
    return true;
  }
  return undefined !== query.by && QueryBy.ROLE !== query.by && undefined !== query.value;
}

/**
 * Extract the inner `element.state` near-miss evidence from a passing `not(element)` result.
 *
 * `negate()` wraps the failing inner result as `{ negated, held: false, saw }`. Only an
 * `element.state` failure proves the locator itself matched a mounted element; other misses (such
 * as `element.role+name`) matched a different element and must not lift the blind spot.
 */
function negatedElementEvidence(evidence: unknown): unknown {
  if ('object' !== typeof evidence || null === evidence) {
    return undefined;
  }
  const saw = (evidence as { saw?: unknown }).saw;
  if ('object' !== typeof saw || null === saw) {
    return undefined;
  }
  const inner = saw as { assertion?: unknown; evidence?: unknown };
  if (ELEMENT_STATE_ASSERTION !== inner.assertion) {
    return undefined;
  }
  return inner.evidence;
}

/**
 * Did the page prove that this state-absence check cannot match an unmounted virtual row (#2298)?
 *
 * One mounted match in another state is not that proof. A virtual list repeats a control in each
 * row, with the same role, name and testid, so an unmounted row can hold a copy in the negated
 * state. The proof is the `outsideVirtualized` answer of the page. The page gives it only when the
 * `scope` is a ref to a live region that is not inside a virtualized list and does not contain one,
 * and the mounted match is not inside one. The search stays in that region, and a row that a list
 * did not render is not in it.
 *
 * The other conditions keep the question about one control: a `scope`, a state, a query that names
 * a specific control, and exactly one mounted match. An unscoped query, a CSS scope, an older page
 * that does not answer, multiple mounted matches and a truncated count all keep the blind spot.
 */
function mountedTargetOutsideVirtualized(predicate: AbsencePredicate, evidence: unknown): boolean {
  if (
    undefined === predicate.state ||
    'string' !== typeof predicate.query?.scope ||
    !namesSpecificElement(predicate.query)
  ) {
    return false;
  }
  if ('object' !== typeof evidence || null === evidence) {
    return false;
  }
  const record = evidence as {
    nearMiss?: unknown;
    nearMissCount?: unknown;
    outsideVirtualized?: unknown;
  };
  if (true !== record.outsideVirtualized) {
    return false;
  }
  if (!Array.isArray(record.nearMiss) || 1 !== record.nearMiss.length) {
    return false;
  }
  return undefined === record.nearMissCount || 1 === record.nearMissCount;
}

/**
 * Roles that are structurally page-level and can never be a virtualized list row. A dialog is
 * always a top-level overlay; a landmark is a page-structural element. Absence of one of these
 * is not threatened by rows a virtualizer unmounted off-screen (#1236).
 */
const NEVER_VIRTUALIZED_ROLES: ReadonlySet<string> = new Set([
  'dialog',
  'alertdialog',
  'banner',
  'contentinfo',
  'main',
]);

/**
 * Did the window see the asserted element itself leave the page, as a page-level node?
 *
 * The virtualized blind spot says an unmounted row could hold the target. A `dom.removed` that
 * names the target by its testid shows that the target was on the page and left (#2176). Only a
 * page-level role counts: a virtualizer unmounts a ROW when it scrolls out of view, and that row's
 * removal says nothing about the data. The blind-spot event carries a count and no container, so
 * the engine cannot tell from it whether a target is outside every virtualized container. Only the
 * page can prove that: see `mountedTargetOutsideVirtualized`.
 */
function sawPageLevelTargetLeave(
  query: AbsencePredicate['query'],
  windowEvents: readonly ReticleEvent[],
): boolean {
  const testid = query?.testid ?? (QueryBy.TESTID === query?.by ? query.value : undefined);
  if (undefined === testid) {
    return false;
  }
  return windowEvents.some(
    (e) =>
      EventType.DOM_REMOVED === e.type &&
      testid === asString(e.data['testid']) &&
      NEVER_VIRTUALIZED_ROLES.has(asString(e.data['role']) ?? ''),
  );
}

/**
 * When an absence assertion targets a page with regions Reticle cannot observe, "the element is
 * absent" means only "it is absent in what I CAN see". Returns a note when that distinction
 * matters, undefined otherwise.
 *
 * Fires on three blind-spot kinds:
 *   - CROSS_ORIGIN_IFRAME (only when the predicate is scoped to a frame region)
 *   - VIRTUALIZED_UNMOUNTED: a row that was never rendered could hold the element. Skipped when
 *     the queried role is structurally page-level, like dialog or a landmark. Skipped when the
 *     window saw the target itself leave as a page-level node. Skipped when the page proved that a
 *     ref `scope` and its one mounted match are outside every virtualized list (#2298).
 *   - CLOSED_SHADOW_ROOT: a subtree Reticle cannot see into
 */
export function absenceBlindSpotNote(
  predicate: AbsencePredicate,
  spots: readonly BlindSpot[],
  windowEvents: readonly ReticleEvent[] = [],
  evidence?: unknown,
): string | undefined {
  // `not(element)` is the third spelling of an absence assertion — the `not` wrapper IS the
  // negation, so the inner predicate will not carry `absent: true`. Unwrap and synthesize it.
  // `not(element { absent: true })` is a double negative — presence — and a positive match is
  // not threatened by an unobservable region.
  if (PredicateKind.NOT === predicate.kind && predicate.predicate !== undefined) {
    if (PredicateKind.ELEMENT === predicate.predicate.kind) {
      if (true === predicate.predicate.absent) {
        return undefined;
      }
      return absenceBlindSpotNote(
        { ...predicate.predicate, absent: true },
        spots,
        windowEvents,
        negatedElementEvidence(evidence),
      );
    }
    return undefined;
  }
  if (PredicateKind.ELEMENT !== predicate.kind || true !== predicate.absent) {
    return undefined;
  }

  const role = roleAsked(predicate.query);
  const virtualizedApplies =
    (undefined === role || !NEVER_VIRTUALIZED_ROLES.has(role)) &&
    !sawPageLevelTargetLeave(predicate.query, windowEvents) &&
    !mountedTargetOutsideVirtualized(predicate, evidence);
  const relevant = spotsHidingMatches(spots, predicate.query, virtualizedApplies);
  if (0 === relevant.length) {
    return undefined;
  }

  const statement = buildCoverageStatement(relevant);
  return `the absence assertion targeted a region Reticle could not observe (${statement.note ?? 'partial coverage'}), so a passing DOM check cannot prove absence`;
}

/** The blind spots that an element this query matches could be inside. */
function spotsHidingMatches(
  spots: readonly BlindSpot[],
  query: AbsencePredicate['query'],
  virtualizedApplies: boolean,
): BlindSpot[] {
  return spots.filter((spot) => {
    if (spot.count <= 0) {
      return false;
    }
    if (spot.kind === BlindSpotKind.CROSS_ORIGIN_IFRAME) {
      return undefined !== query?.scope;
    }
    if (spot.kind === BlindSpotKind.VIRTUALIZED_UNMOUNTED) {
      return virtualizedApplies;
    }
    return spot.kind === BlindSpotKind.CLOSED_SHADOW_ROOT;
  });
}

/** The role a query asks for, in either spelling. */
function roleAsked(query: AbsencePredicate['query']): string | undefined {
  return query?.role ?? (QueryBy.ROLE === query?.by ? query.value : undefined);
}

/** What matches that Reticle could not see mean for a verdict. Both are inputs to `decideVerified`. */
export interface UnseenMatches {
  /** A pass that a match in an unseen region would undo. */
  absenceBlindSpot?: string;
  /** A count that failed on too few, which matches in an unseen region could make up. */
  tooFewBlindSpot?: string;
}

/**
 * Could elements that Reticle did not see change this answer (#1780)?
 *
 * An absence can be wrong by one unseen element. So can a count, in both directions: rows that a
 * virtualized list did not render can push a passing count over its maximum, or bring a failing one
 * up to its minimum. They cannot repair a count that already found too many, and they cannot undo a
 * minimum that is met, so those two answers stand.
 */
export function unseenMatches(
  predicate: Predicate,
  spots: readonly BlindSpot[],
  windowEvents: readonly ReticleEvent[],
  evidence: unknown,
): UnseenMatches {
  if (PredicateKind.ELEMENT !== predicate.kind || predicate.count === undefined) {
    const note = absenceBlindSpotNote(predicate, spots, windowEvents, evidence);
    return note === undefined ? {} : { absenceBlindSpot: note };
  }
  const { max } = countBounds(predicate.count);
  if (0 === max) {
    const { query, state = COUNTED_STATE } = predicate;
    const none = { kind: predicate.kind, query, state, absent: true };
    const note = absenceBlindSpotNote(none, spots, windowEvents, evidence);
    return note === undefined ? {} : { absenceBlindSpot: note };
  }
  const facts: Record<string, unknown> =
    'object' === typeof evidence && null !== evidence ? { ...evidence } : {};
  const tooFew = true === facts[CountFact.FEWER_THAN_ASKED];
  if (!tooFew && max === undefined) {
    return {};
  }
  const role = roleAsked(predicate.query);
  const virtualizedApplies =
    true !== facts[CountFact.OUTSIDE_VIRTUALIZED] &&
    (undefined === role || !NEVER_VIRTUALIZED_ROLES.has(role));
  const relevant = spotsHidingMatches(spots, predicate.query, virtualizedApplies);
  if (0 === relevant.length) {
    return {};
  }
  const unseen = buildCoverageStatement(relevant).note ?? 'partial coverage';
  const note =
    `the count covers only the elements Reticle could see (${unseen}), so more can match. Count the ` +
    'data instead (a state or response check), or give a `scope` ref outside the unseen region';
  return tooFew ? { tooFewBlindSpot: note } : { absenceBlindSpot: note };
}

/** The impeaching note for a transport gap, or undefined when the window was intact. */
export function transportGapNote(events: readonly ReticleEvent[]): string | undefined {
  const dropped = droppedByTransport(events);
  return 0 === dropped
    ? undefined
    : `${String(dropped)} event(s) in this window were lost in transport (a browser queue overflow, or a frame the daemon could not read), so events that would have contradicted this may never have arrived`;
}

/**
 * Is the state channel dark?
 *
 * Nothing subscribed means NO state change is observed, so an empty `stateDiffs` is a statement
 * about Reticle rather than about the app. Derived here, once, because two callers now need it —
 * the act path's causal summary and the instrumentation-gap surface — and a second spelling of this
 * predicate would eventually disagree with the first about what "unwatched" means.
 */
export function isStateUnwatched(spots: readonly BlindSpot[]): boolean {
  return spots.some((spot) => spot.kind === BlindSpotKind.UNWATCHED_STATE && spot.count > 0);
}

/**
 * Does a passing verdict on this predicate REST on the window being complete?
 *
 * Only an absence claim does. A positive assertion that passed found its evidence, and events aged
 * out elsewhere in the buffer do not unmake it. An absence claim concluded "nothing is there" — and
 * the thing the buffer dropped is precisely the disproof, so "absent" degrades to "absent in what I
 * still hold".
 *
 * The distinction is not optional. Scarce-loss is recorded for AGE eviction too, so `lostSince(0)`
 * is true on any session older than the 60s cutoff; impeaching every verdict over a caller-chosen
 * window would make `unknown` the answer to everything, which this repo has already paid for once.
 */
export function restsOnCompleteWindow(predicate: {
  kind: string;
  absent?: boolean;
  count?: ElementCount;
  predicate?: unknown;
}): boolean {
  if (PredicateKind.NOT === predicate.kind) {
    return true;
  }
  if (PredicateKind.SETTLED === predicate.kind) {
    return true;
  }
  // An exact cardinality of ZERO is the third spelling of an absence claim, and reading only
  // `absent` missed it: `{ kind: "net", urlContains: "/api/auth/sign-in", count: 0 }` says "this
  // request was never made", and the call the buffer evicted is precisely the disproof. It was
  // graded `yes` over a window known to have lost scarce evidence — the exact false green the two
  // clauses above exist to prevent, reached by the one spelling they did not cover (#668).
  //
  // Only a count that allows zero. `count: 2` asserts calls were MADE and found them; events aged out elsewhere in the
  // buffer do not unmake a positive finding, which is the same reason a plain presence assertion is
  // left alone here.
  if (countAllowsNone(predicate.count)) {
    return true;
  }
  return true === predicate.absent;
}

const EVENT_HISTORY_CHANNELS: ReadonlySet<ChannelId> = new Set([
  ChannelId.NET,
  ChannelId.SIGNAL,
  ChannelId.LOG,
]);

/**
 * For a failing assertion whose buffer lost events: does the failure rest on a clause that reads
 * event history?
 *
 * An `allOf` that failed could have failed on ANY child. A child whose evidence IS present in
 * the window passed; only a child whose evidence is ABSENT could have failed, and if that child
 * reads event history the failure might be the buffer's fault. Checking the window events against
 * each event-history child is what tells `allOf[{net /a}, {element Submit}]` apart from
 * `allOf[{net /a}, {element Submit}]` where the request is present and only the button is missing.
 */
export function failingClauseReadsLostChannel(
  predicate: Predicate,
  windowEvents: readonly ReticleEvent[],
): boolean {
  if (PredicateKind.ALL_OF !== predicate.kind || 0 === predicate.predicates.length) {
    return channelsReadBy(predicate).some((ch) => EVENT_HISTORY_CHANNELS.has(ch));
  }
  for (const child of predicate.predicates) {
    if (!channelsReadBy(child).some((ch) => EVENT_HISTORY_CHANNELS.has(ch))) {
      continue;
    }
    if (!childEvidencePresent(child, windowEvents)) {
      return true;
    }
  }
  return false;
}

function childEvidencePresent(child: Predicate, events: readonly ReticleEvent[]): boolean {
  if (PredicateKind.NET === child.kind) {
    const url = child.urlContains;
    if (url === undefined || 0 === url.length) {
      return false;
    }
    return events.some(
      (e) =>
        EventType.NET_REQUEST === e.type &&
        'string' === typeof e.data['url'] &&
        e.data['url'].includes(url),
    );
  }
  if (PredicateKind.SIGNAL === child.kind) {
    const name = child.name;
    if (name === undefined) {
      return false;
    }
    return events.some((e) => EventType.SIGNAL === e.type && asString(e.data['name']) === name);
  }
  if (PredicateKind.CONSOLE === child.kind) {
    return events.some((e) => 'string' === typeof e.type && e.type.startsWith('console.'));
  }
  return false;
}

/** The coverage-line spot for a window where `readStateRender` abstained for a canvas, else none. */
export function canvasPaintSpots(
  events: readonly ReticleEvent[],
  options: Pick<ContradictionOptions, 'actionSince' | 'prior'>,
): BlindSpot[] {
  if (StateRender.CANVAS_UNOBSERVED !== readStateRender(events, options)) {
    return [];
  }
  const canvases = new Set(
    events
      .filter((e) => EventType.CANVAS_DIGEST === e.type && false !== e.data['visible'])
      .map((e) => e.ref ?? ''),
  );
  return [{ kind: BlindSpotKind.CANVAS_PAINT_UNOBSERVED, count: canvases.size }];
}
