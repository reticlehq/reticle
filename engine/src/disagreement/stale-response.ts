import { ContradictionKind, EventType, wasCancelled, type ReticleEvent } from '@reticlehq/core';
import type { OwnContradiction } from './contradiction-types.js';

/**
 * Overlapping reads of one endpoint that settled in the WRONG ORDER.
 *
 * Reproduced deterministically on a shipments console: a filter click issues `?status=all`, a second
 * click 60ms later issues `?status=held`, the server answers `held` in 90ms and `all` in 700ms — so
 * the superseded response arrives last and overwrites the current one. The control reads "held" and
 * every row on screen is some other status. Both requests are 200, the page settles, and no channel
 * disagrees with any other. This is a false green that survives every check Reticle had.
 *
 * The evidence is the INTERLEAVING, which exists only in a request timeline. A screenshot cannot hold
 * it, a DOM snapshot cannot hold it, and by the time anyone inspects the page it is gone.
 *
 * Deliberately narrow, because a wrong accusation here is expensive:
 *
 *  - same path, DIFFERENT query — two reads of the same resource, not a retry (that is
 *    `DUPLICATE_REQUEST`) and not two unrelated endpoints.
 *  - genuinely OVERLAPPING — the second was issued before the first came back. Sequential requests
 *    that happen to arrive out of order are impossible; sequential requests are not a race.
 *  - reads only. A GET is idempotent and replaceable, so "the later one wins" is the intent. Two
 *    overlapping writes are a different (and worse) problem, reported by other rules.
 */

/** A request the SDK saw start and finish, with both times. */
interface Flight {
  id: string;
  url: string;
  method: string;
  issuedAt: number;
  settledAt: number;
}

function pathOf(url: string): string {
  const q = url.indexOf('?');
  return -1 === q ? url : url.slice(0, q);
}

function queryOf(url: string): string {
  const q = url.indexOf('?');
  return -1 === q ? '' : url.slice(q + 1);
}

/**
 * Parameters that ENUMERATE a collection rather than select within it.
 *
 * Two overlapping reads that differ only in these are a fan-out, not a race: an app fetching page 0
 * and page 5 in parallel wants both, and whichever lands last is not overwriting the other. Measured
 * against a synthetic dashboard doing parallel pagination — every run reported a race, because the
 * requests do overlap and do settle out of order, and the original rule looked no further than that.
 *
 * A filter race differs in a SELECTING parameter (`status`, `q`, a date range): the second request
 * makes the first obsolete, both answer into the same view, and the slower one wins.
 *
 * Held as normalised names (see `normalisedParam`), because one parameter has many spellings. The
 * set once held `pageSize` and `per_page` verbatim, so `page_size` was a selecting parameter, and a
 * page query (`page_size=25`) racing its own count query (`page_size=1`) was reported as stale (#1677).
 * `last` stays out on purpose: `last=7d` is a window, and a window selects.
 *
 * The name alone does not decide it, because the same names carry filters: `first=John` against
 * `first=Jane`, or a date range in `start` and `end`, read as paging while only names were compared.
 * A count or a position pages with whole numbers, and a cursor pages with anything but a date.
 */
const POSITION_PARAMS = new Set([
  'page',
  'pagenumber',
  'offset',
  'skip',
  'limit',
  'size',
  'take',
  'top',
  'first',
  'perpage',
  'pagesize',
  'start',
  'end',
]);

/** Opaque tokens from the previous answer, so any value pages: except a date, which filters. */
const CURSOR_PARAMS = new Set(['cursor', 'after', 'before']);

const WHOLE_NUMBER = /^\d+$/;
/** `2026-01-01`, `2026-01-01T09:00:00Z`. */
const DATE = /^\d{4}-\d{2}-\d{2}/;

/** `page_size`, `page-size`, `PageSize`, `page[size]` and `$skip` as `pagesize` … `skip`. */
const normalisedParam = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether `key` going from one value to the other moves through the collection, not within it. */
function enumerates(key: string, one: string | null, other: string | null): boolean {
  const name = normalisedParam(key);
  if (POSITION_PARAMS.has(name)) {
    return WHOLE_NUMBER.test(one ?? '') && WHOLE_NUMBER.test(other ?? '');
  }
  if (CURSOR_PARAMS.has(name)) {
    return !DATE.test(one ?? '') && !DATE.test(other ?? '');
  }
  return false;
}

/** Whether the two queries differ ONLY in how much of the same collection they ask for. */
function differsOnlyByEnumeration(first: string, second: string): boolean {
  const a = new URLSearchParams(first);
  const b = new URLSearchParams(second);
  const keys = new Set([...a.keys(), ...b.keys()]);
  let differed = false;
  for (const key of keys) {
    if (a.get(key) === b.get(key)) {
      continue;
    }
    if (!enumerates(key, a.get(key), b.get(key))) {
      return false;
    }
    differed = true;
  }
  return differed;
}

/**
 * Parameters that NAME a resource. Two reads differing in one of these fetch two different things
 * (a tile grid's `?id=1` and `?id=2`), and neither answer can overwrite the other's view.
 */
const IDENTITY_PARAMS = new Set(['id', 'ids', 'uuid', 'slug', 'key']);

/** Different projections ask for differently shaped answers, both of which the app may need. */
const PROJECTION_PARAMS = new Set(['select', 'fields', 'columns', 'include', 'expand']);

/**
 * Parameters that pick the OPERATION on one route (`?action=candles`, `?action=news`). Two reads
 * that differ in one of these call two handlers whose answers feed two parts of the page, so neither
 * can be stale for the other. `type` and `kind` are not here: they are usually filters, and a filter
 * change is the race this rule exists for.
 */
const OPERATION_PARAMS = new Set(['action', 'op', 'operation', 'endpoint', 'resource', 'method']);

/**
 * Issued this close together, two requests came from one task (a `Promise.all`, two effects in one
 * commit), so no later intent superseded the first: they are a fan-out, not a race (#1225).
 * ponytail: a time bound stands in for "same task", which the event stream does not carry. A slow
 * commit can space its effects wider than this; carry an issuing-task id if that shows up.
 */
const SAME_TASK_MS = 2;

/**
 * Whether the second read could have made the first obsolete. Not when they ask for differently
 * shaped answers (different key sets or projections), not when they name different resources, and
 * not when only enumeration changed.
 */
function couldSupersede(first: string, second: string): boolean {
  const a = new URLSearchParams(first);
  const b = new URLSearchParams(second);
  const keysA = [...new Set(a.keys())].sort().join('&');
  const keysB = [...new Set(b.keys())].sort().join('&');
  if (keysA !== keysB) {
    return false;
  }
  for (const key of IDENTITY_PARAMS) {
    if (a.get(key) !== b.get(key)) {
      return false;
    }
  }
  for (const key of PROJECTION_PARAMS) {
    if (a.get(key) !== b.get(key)) {
      return false;
    }
  }
  for (const key of OPERATION_PARAMS) {
    if (a.get(key) !== b.get(key)) {
      return false;
    }
  }
  return !differsOnlyByEnumeration(first, second);
}

/** Pair NET_PENDING with its NET_REQUEST by the id both carry. Unpaired events are still in flight. */
function flights(events: readonly ReticleEvent[]): Flight[] {
  const issued = new Map<string, { url: string; method: string; at: number }>();
  const out: Flight[] = [];
  for (const event of events) {
    const id = 'string' === typeof event.data['id'] ? event.data['id'] : undefined;
    if (id === undefined) {
      continue;
    }
    const at = 'number' === typeof event.t ? event.t : 0;
    if (event.type === EventType.NET_PENDING) {
      const url = 'string' === typeof event.data['url'] ? event.data['url'] : '';
      const method = 'string' === typeof event.data['method'] ? event.data['method'] : 'GET';
      issued.set(id, { url, method, at });
      continue;
    }
    // A cancelled read brought no answer, so it cannot be the answer another one overwrote (#2789).
    if (event.type !== EventType.NET_REQUEST || wasCancelled(event.data)) {
      continue;
    }
    const start = issued.get(id);
    if (start === undefined) {
      continue;
    } // started before this window — its ordering is unknowable
    out.push({
      id,
      url: start.url,
      method: start.method.toUpperCase(),
      issuedAt: start.at,
      settledAt: at,
    });
  }
  return out;
}

/**
 * Most recent flights compared per endpoint.
 *
 * The comparison is pairwise, so an unbounded window is quadratic: measured at 548ms for 2000
 * concurrent reads of one endpoint, paid on EVERY verdict. A verdict that costs half a second is a
 * verdict agents stop asking for. Racing requests are adjacent in time by definition, so the most
 * recent flights are where a race can be; older ones cannot overlap them anyway.
 *
 * Bounded rather than silent: this is a detection ceiling, not a truncation of reported data — a race
 * among more than this many simultaneous reads of ONE endpoint goes unreported, and that is a
 * deliberate trade for a hot path that runs on every assert.
 */
const MAX_FLIGHTS_PER_PATH = 60;

/** The one contradiction, or none. Reported once per window — a race is a fact about the window. */
/**
 * How long after a superseded response lands we look for the app reacting to it.
 *
 * A handler runs on the microtask that resolves the fetch; the render follows within a frame or two.
 * Beyond this the connection between the response and any change is speculation.
 */
const APPLY_WINDOW_MS = 500;

/**
 * How far BEFORE the completion stamp a reaction still counts as reacting to it.
 *
 * Not a fudge factor — a correction for which of the two is stamped first. `NET_REQUEST` is emitted
 * when the observer's wrapper sees the fetch settle, and the app's own handler runs on the same
 * microtask; in practice the app's state write, signal and DOM text land at or a millisecond BEFORE
 * the completion event that caused them.
 *
 * So a strictly-forward window could not see the application at all, and the rule could never fire on
 * real traffic however plainly the app misbehaved. Sixteen passing unit tests did not catch that,
 * because synthetic events are written with the reaction placed after the cause.
 */
const APPLY_SLACK_MS = 100;

/** The store path or DOM text element a comparable reaction changed, when the event names one. */
function reactionTarget(event: ReticleEvent): string | undefined {
  if (event.type === EventType.STATE_CHANGE) {
    const path = event.data['path'];
    if ('string' !== typeof path) {
      return undefined;
    }
    const name = 'string' === typeof event.data['name'] ? event.data['name'] : '';
    return `state:${name}:${path}`;
  }
  return event.type === EventType.DOM_TEXT && event.ref !== undefined
    ? `dom:${event.ref}`
    : undefined;
}

/** Whether a reaction belongs to this flight rather than another completion or request start. */
function belongsTo(event: ReticleEvent, flight: Flight, all: readonly Flight[]): boolean {
  if (event.t < flight.settledAt - APPLY_SLACK_MS || event.t > flight.settledAt + APPLY_WINDOW_MS) {
    return false;
  }
  const reacts =
    event.type === EventType.STATE_CHANGE ||
    event.type === EventType.SIGNAL ||
    event.type === EventType.DOM_TEXT ||
    event.type === EventType.DOM_ADDED ||
    event.type === EventType.DOM_REMOVED ||
    event.type === EventType.DOM_ATTR;
  // A reaction belongs to the completion nearest it. The slack also admits the newer response's
  // render before the loser and a later request's loading write, so compare request starts too.
  const own = Math.abs(event.t - flight.settledAt);
  return (
    reacts &&
    !all.some(
      (other) =>
        other.id !== flight.id &&
        (Math.abs(event.t - other.settledAt) < own || Math.abs(event.t - other.issuedAt) < own),
    )
  );
}

/**
 * Did the app REACT to this response — did anything user-visible move after it landed?
 *
 * The question the rule could not previously ask, and the difference between a defect and a
 * correctly-handled race. An app that guards against superseded responses still RACES: two requests
 * overlap and settle out of order exactly as before. What it does not do is act on the loser.
 *
 * Without this check the rule fires identically on both, which is worse than not having it: a
 * detector that accuses correct code teaches people to ignore it, and it takes the true positives
 * down with it.
 */
function appliedAfter(
  events: readonly ReticleEvent[],
  loser: Flight,
  winner: Flight,
  all: readonly Flight[],
): boolean {
  const winnerReactions = events.filter((event) => belongsTo(event, winner, all));
  const winnerTargets = new Set(
    winnerReactions.map(reactionTarget).filter((target): target is string => target !== undefined),
  );
  const winnerTargetKinds = new Set(
    [...winnerTargets].map((target) => target.slice(0, target.indexOf(':'))),
  );
  const winnerChangedDomStructure = winnerReactions.some(
    (event) => event.type === EventType.DOM_ADDED || event.type === EventType.DOM_REMOVED,
  );
  return events.some((event) => {
    if (!belongsTo(event, loser, all)) {
      return false;
    }
    // Different known targets rule out an overwrite only when they are comparable. Signals, older SDK
    // events and targets of another kind keep the timing fallback because the stream cannot compare them.
    const target = reactionTarget(event);
    if (target === undefined) {
      return true;
    }
    // A structural change can contain the loser's text target, so different refs are not comparable.
    if (event.type === EventType.DOM_TEXT && winnerChangedDomStructure) {
      return true;
    }
    const kind = target.slice(0, target.indexOf(':'));
    return !winnerTargetKinds.has(kind) || winnerTargets.has(target);
  });
}

/**
 * `oneIntent`: the window was opened by one discrete action (a click, a select) and holds only what
 * followed it. A superseding race needs a second intent issued while the first read is in flight, so
 * such a window has none: two reads of one path are panels the action loaded, not a filter that
 * changed. Known blind spot: one click whose effect fetches with a stale dependency and then the fresh
 * one is also one intent, and is not reported.
 */
export function findStaleResponses(
  events: readonly ReticleEvent[],
  options: { oneIntent?: boolean } = {},
): OwnContradiction[] {
  if (true === options.oneIntent) {
    return [];
  }
  // Grouped by path first: two reads of DIFFERENT endpoints can never race, and comparing them was
  // the bulk of the work on any real page, which talks to many endpoints at once.
  const byPath = new Map<string, Flight[]>();
  const all = flights(events);
  for (const flight of all) {
    if (flight.method !== 'GET') {
      continue;
    }
    const path = pathOf(flight.url);
    const group = byPath.get(path) ?? [];
    group.push(flight);
    byPath.set(path, group);
  }
  for (const group of byPath.values()) {
    const reads = group.slice(-MAX_FLIGHTS_PER_PATH);
    const found = raceIn(reads, events, all);
    if (found !== undefined) {
      return [found];
    }
  }
  return [];
}

function raceIn(
  reads: readonly Flight[],
  events: readonly ReticleEvent[],
  all: readonly Flight[],
): OwnContradiction | undefined {
  for (const first of reads) {
    for (const second of reads) {
      if (first.id === second.id) {
        continue;
      }
      if (second.issuedAt <= first.issuedAt) {
        continue;
      } // `first` must be the earlier request
      if (second.issuedAt >= first.settledAt) {
        continue;
      } // sequential, not overlapping
      if (second.settledAt >= first.settledAt) {
        continue;
      } // settled in order — no race
      if (queryOf(first.url) === queryOf(second.url)) {
        continue;
      } // a retry, not a superseding query
      if (second.issuedAt - first.issuedAt < SAME_TASK_MS) {
        continue;
      } // one task's fan-out
      if (!couldSupersede(queryOf(first.url), queryOf(second.url))) {
        continue;
      }
      // The race happened. Whether it MATTERS is whether the app acted on the loser — an app that
      // drops superseded responses races just as visibly and is not broken.
      if (!appliedAfter(events, first, second, all)) {
        continue;
      }
      return {
        kind: ContradictionKind.STALE_RESPONSE_APPLIED,
        claim: `both reads of ${pathOf(first.url)} returned successfully and the page settled`,
        counter: `the SUPERSEDED request (${queryOf(first.url)}) settled ${String(Math.max(0, first.settledAt - second.settledAt))}ms AFTER the one that replaced it (${queryOf(second.url)}), so the screen is showing the older query's data`,
        detail:
          'a filter/search race: the newer request was issued while the older was still in flight, and the older answered last, so whichever query the server happens to be slower at wins — unless the app cancels superseded requests or drops responses that no longer match current state',
      };
    }
  }
  return undefined;
}
