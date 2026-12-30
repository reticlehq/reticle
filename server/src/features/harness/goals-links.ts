/**
 * The links goal kind for a check-only task that asks about every link on a page ("check every
 * link", "check all links", "find broken links"), and the page-fault rules it shares with
 * `judgeSmoke` (`first-verdict.ts`) so the two never disagree about what makes a link broken.
 */
import {
  CRAWL_DEFAULTS,
  EventType,
  NetInitiator,
  RETICLE_URL_PARAM,
  ReticleTool,
  Verified,
  VerifiedReason,
  asRecord,
  type ReticleEvent,
} from '@reticlehq/core';
import type { GoalCheck } from './goals.js';
import type { ToolOutcome } from './harness.js';

/** What one page did, read from its own document's events. */
export interface PageFacts {
  /** The url the check opened. */
  url: string;
  /** The page came back with Reticle connected, at the url asked for. */
  arrived: boolean;
  /** Where the page went instead, when it went somewhere else. */
  landedOn?: string;
  /** The HTTP status of the document, when the browser reported one. */
  documentStatus?: number;
  /** Why the document request failed when the server gave no HTTP status. */
  documentError?: string;
  consoleErrors: string[];
  failedRequests: string[];
}

const ABORTED = /abort/i;
const text = (value: unknown): string | undefined =>
  'string' === typeof value ? value : undefined;
const num = (value: unknown): number | undefined => ('number' === typeof value ? value : undefined);

/** A subresource request that failed: an error status, or no answer that the page did not cancel. */
function failure(e: ReticleEvent): string | undefined {
  if (EventType.NET_REQUEST !== e.type || NetInitiator.DOCUMENT === e.data['initiator']) {
    return undefined;
  }
  const where = `${text(e.data['method']) ?? 'GET'} ${text(e.data['url']) ?? ''}`;
  const status = num(e.data['status']);
  if (status !== undefined && status >= CRAWL_DEFAULTS.FAILED_STATUS) {
    return `${where}: HTTP ${String(status)}`;
  }
  const error = text(e.data['error']);
  if (0 === status && error !== undefined && !ABORTED.test(error)) {
    return `${where}: ${error}`;
  }
  return undefined;
}

/** Why the document's own request failed when it carried an error instead of an HTTP status. */
function documentFailure(load: ReticleEvent | undefined): string | undefined {
  if (load === undefined) {
    return undefined;
  }
  const status = num(load.data['status']);
  const error = text(load.data['error']);
  if ((status === undefined || 0 === status) && error !== undefined && !ABORTED.test(error)) {
    return error;
  }
  return undefined;
}

/**
 * The facts of the page now on screen. Events of an earlier document are left out: the check
 * reloads each page, and what the old document did is not this page's fault.
 */
export function pageFactsOf(
  url: string,
  events: readonly ReticleEvent[],
  nav: { arrived: boolean; landedOn?: string },
): PageFacts {
  const loads = events.filter(
    (e) => EventType.NET_REQUEST === e.type && NetInitiator.DOCUMENT === e.data['initiator'],
  );
  const load = loads.at(-1);
  const documentId = load?.documentId ?? events.at(-1)?.documentId;
  const current = events.filter(
    (e) => documentId === undefined || e.documentId === undefined || e.documentId === documentId,
  );
  const documentStatus = num(load?.data['status']);
  const documentError = documentFailure(load);
  return {
    url,
    arrived: nav.arrived,
    ...(nav.landedOn === undefined ? {} : { landedOn: nav.landedOn }),
    ...(documentStatus === undefined ? {} : { documentStatus }),
    ...(documentError === undefined ? {} : { documentError }),
    consoleErrors: current
      .filter((e) => EventType.CONSOLE_ERROR === e.type || EventType.ERROR_UNCAUGHT === e.type)
      .map((e) => text(e.data['message']) ?? e.type),
    failedRequests: current.flatMap((e) => {
      const failed = failure(e);
      return failed === undefined ? [] : [failed];
    }),
  };
}

/**
 * A link that ends the signed-in session. Opening it would check the rest of the app signed out.
 * ponytail: the same words the crawl leaves alone; `harness` is a sink, so it is said here.
 */
const ENDS_SESSION = /\b(?:sign ?out|log ?out|sign ?off|log ?off)\b/i;

/** The most links one smoke check opens. Each one is a page load. */
export const MAX_LINKS_OPENED = 8;
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const RETICLE_PARAMS: readonly string[] = Object.values(RETICLE_URL_PARAM);

/** A URL without the query parameters Reticle adds to leased tabs. */
export function stripReticleParams(url: string): string {
  try {
    const parsed = new URL(url);
    for (const param of RETICLE_PARAMS) {
      parsed.searchParams.delete(param);
    }
    return parsed.href;
  } catch {
    return url;
  }
}

/** A same-origin link identity: pathname without trailing slashes plus non-Reticle query. */
export function linkKey(url: string): string {
  try {
    const parsed = new URL(stripReticleParams(url));
    return `${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return url;
  }
}

/** The path and query of a URL, without Reticle's own parameters. */
export function pathOf(url: string): string {
  try {
    const parsed = new URL(stripReticleParams(url));
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/**
 * The same-origin pages the links on `pageUrl` lead to, once each, without the page itself and
 * without a link that ends the session. `found` counts them all, so a capped list says so.
 */
export function linksToOpen(
  pageUrl: string,
  links: readonly { name: string; href: string }[],
  max: number = MAX_LINKS_OPENED,
): { open: string[]; found: number } {
  const here = new URL(stripReticleParams(pageUrl));
  const seen = new Set<string>([linkKey(here.href)]);
  const pages: string[] = [];
  for (const link of links) {
    let target: URL;
    try {
      target = new URL(link.href, here);
    } catch {
      continue;
    }
    if (!WEB_PROTOCOLS.has(target.protocol) || target.origin !== here.origin) {
      continue;
    }
    if (ENDS_SESSION.test(link.name) || ENDS_SESSION.test(target.pathname.replace(/[/-]/g, ' '))) {
      continue;
    }
    for (const param of RETICLE_PARAMS) {
      target.searchParams.delete(param);
    }
    target.hash = '';
    const key = linkKey(target.href);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    pages.push(target.href);
  }
  return { open: pages.slice(0, max), found: pages.length };
}

/** Why a page did not load, or undefined when it loaded. */
export function notLoaded(page: PageFacts): string | undefined {
  // A page that went somewhere else (a redirect to a dashboard, or to sign in) did open.
  if (!page.arrived && page.landedOn === undefined) {
    return 'it did not load, or Reticle could not connect to it';
  }
  if (page.documentStatus !== undefined && page.documentStatus >= CRAWL_DEFAULTS.FAILED_STATUS) {
    return `the server answered HTTP ${String(page.documentStatus)}`;
  }
  if (page.documentError !== undefined) {
    return page.documentError;
  }
  return undefined;
}

/** The faults of one page, one sentence each. Shared by `judgeSmoke` and links-goal grading. */
export function faultsOf(page: PageFacts, label: string): string[] {
  const missed = notLoaded(page);
  return [
    ...(missed === undefined ? [] : [`${label} did not open: ${missed}.`]),
    ...page.consoleErrors.map((message) => `Console error on ${label}: ${message}`),
    ...page.failedRequests.map((request) => `Failed request on ${label}: ${request}`),
  ];
}

/** The label of a links goal check in `goals`. */
export const LINKS_GOAL_TEXT = 'every same-origin link on the page';

/** What was read from the opening page before a links-check drive began. */
export interface OpeningLinks {
  /** The opening page's URL, without Reticle's own query parameters. */
  pageUrl: string;
  /** Unique same-origin link URLs on the opening page (excluding self and sign-out). */
  links: readonly string[];
  /** Total same-origin links found among the elements read on the opening page. */
  found: number;
  /** True when the link query hit its read limit and omitted additional link elements. */
  truncated?: boolean;
  /** Number of link elements beyond the read limit that were not read. */
  unread?: number;
  /** Document ids already present before this drive started. */
  priorDocuments?: ReadonlySet<string>;
  /** The opening page's document id at snapshot time, so post-drive SPA route changes still grade. */
  openingDocumentId?: string;
  /** Event count already present in the session before this drive started. */
  priorEventCount?: number;
}

const QUOTED =
  /(?<![^\s([])"([^\n]{1,200}?)"(?![^\s.,;!?)\]])|“([^”"\n]{1,200})[”"]|"([^"”\n]{1,200})”/g;
const ADDRESS = /\b(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/g;
const CLAUSE_END = /[,;]|\.(?=\s|$)|\band then\b|\bthen\b|\band\b/;
const LOOK_LEADS = [
  'open',
  'go to',
  'visit',
  'navigate to',
  'load',
  'view',
  'read',
  'look at',
] as const;
const PAGE_ITSELF =
  /^(?:it|\/\S*|(?:the|this|that) (?:page|site|website|app|url|address|home ?page))?$/;

const onlyLooks = (clause: string): boolean =>
  LOOK_LEADS.some(
    (s) =>
      (clause === s || clause.startsWith(`${s} `)) &&
      PAGE_ITSELF.test(clause.slice(s.length).trim()),
  );

/** A clause that checks text content rather than whether links open without fault. */
const TEXT_ASSERTION = /\b(?:say|show|display|read|contain)s?\b/;
const ALL_LINKS_CHECK =
  /^(?:check|verify|confirm|ensure|make sure|see (?:that|if))\b.*\b(?:every|all(?:\s+the)?|each)\s+links?\b/;
const BROKEN_LINKS_CHECK =
  /^(?:check|verify|confirm|ensure|make sure|see (?:that|if)|find|look for)\b.*\b(?:broken|dead)\s+links?\b/;
const NO_BROKEN_LINKS_CHECK =
  /^(?:check|verify|confirm|ensure|make sure|see (?:that|if))\b.*\b(?:no|none of the)\s+links?\b.*\b(?:broken|dead|fail)/;
const BARE_LINKS_CHECK =
  /^(?:check|verify|confirm|ensure|make sure)\s+(?:the\s+)?links(?:\s+(?:on|in)\b.*|\s+(?:work|open|load)\b.*)?$/;

function isLinkCheckClause(clause: string): boolean {
  if (TEXT_ASSERTION.test(clause)) {
    return false;
  }
  return (
    ALL_LINKS_CHECK.test(clause) ||
    BROKEN_LINKS_CHECK.test(clause) ||
    NO_BROKEN_LINKS_CHECK.test(clause) ||
    BARE_LINKS_CHECK.test(clause)
  );
}

/**
 * Whether `persona` is a check-only task that asks to check the links on the page ("check every
 * link", "check all links", "find broken links"). A task that acts first ("sign in and check every
 * link") returns false because the opening page is not the page whose links it asked to check.
 */
export function asksToCheckLinks(persona: string | undefined): boolean {
  if (persona === undefined) {
    return false;
  }
  const clauses = persona
    .replace(QUOTED, ' ')
    .replace(ADDRESS, ' ')
    .toLowerCase()
    .split(CLAUSE_END)
    .map((c) => c.replace(/\s+/g, ' ').trim())
    .filter((c) => 0 < c.length);
  return (
    clauses.some(isLinkCheckClause) && clauses.every((c) => isLinkCheckClause(c) || onlyLooks(c))
  );
}

function resolveSameOrigin(raw: string | undefined, baseUrl: string): string | undefined {
  if (raw === undefined || 0 === raw.length) {
    return undefined;
  }
  try {
    const base = new URL(stripReticleParams(baseUrl));
    const resolved = new URL(raw, base);
    if (!WEB_PROTOCOLS.has(resolved.protocol) || resolved.origin !== base.origin) {
      return undefined;
    }
    return stripReticleParams(resolved.href);
  } catch {
    return undefined;
  }
}

function unwrapRun(call: ToolOutcome): ToolOutcome {
  if (ReticleTool.RUN !== call.name) {
    return call;
  }
  const args = asRecord(call.args);
  const name = text(args['tool']);
  return name === undefined ? call : { ...call, name, args: asRecord(args['args']) };
}

function pickFacts(prev: PageFacts | undefined, next: PageFacts): PageFacts {
  if (prev === undefined) {
    return next;
  }
  const prevFaults = faultsOf(prev, '').length;
  const nextFaults = faultsOf(next, '').length;
  if (0 < prevFaults && 0 === nextFaults) {
    return prev;
  }
  return next;
}

/**
 * Group post-drive events into document buckets (preserving documentId boundaries) and build
 * per-link `PageFacts` for every same-origin link on the opening page that the drive opened.
 */
export function linkFactsFromDrive(
  opening: OpeningLinks,
  events: readonly ReticleEvent[],
  toolCalls: readonly ToolOutcome[] = [],
): PageFacts[] {
  const expectedByKey = new Map<string, string>();
  for (const url of opening.links) {
    expectedByKey.set(linkKey(url), url);
  }
  if (opening.priorEventCount !== undefined && events.length < opening.priorEventCount) {
    return [];
  }
  const postEvents =
    opening.priorEventCount !== undefined ? events.slice(opening.priorEventCount) : events;
  const priorDocs = opening.priorDocuments ?? new Set<string>();

  // Group events by documentId (falling back to sequential document boundaries when documentId is absent).
  const docGroups: { documentId?: string; events: ReticleEvent[] }[] = [];
  const byDocId = new Map<string, { documentId?: string; events: ReticleEvent[] }>();
  let anonymous: { documentId?: string; events: ReticleEvent[] } | undefined;
  for (const event of postEvents) {
    if (event.documentId !== undefined) {
      let group = byDocId.get(event.documentId);
      if (group === undefined) {
        group = { documentId: event.documentId, events: [] };
        byDocId.set(event.documentId, group);
        docGroups.push(group);
      }
      group.events.push(event);
      continue;
    }
    const isDocLoad =
      EventType.NET_REQUEST === event.type && NetInitiator.DOCUMENT === event.data['initiator'];
    if (isDocLoad || anonymous === undefined) {
      anonymous = { events: [] };
      docGroups.push(anonymous);
    }
    anonymous.events.push(event);
  }

  const byKey = new Map<string, PageFacts>();
  const docEventsByKey = new Map<string, ReticleEvent[]>();

  // 1. Full document loads (MPA links).
  for (const group of docGroups) {
    if (group.documentId !== undefined && priorDocs.has(group.documentId)) {
      continue;
    }
    const load = group.events
      .filter(
        (e) => EventType.NET_REQUEST === e.type && NetInitiator.DOCUMENT === e.data['initiator'],
      )
      .at(-1);
    const resolved = resolveSameOrigin(text(load?.data['url']), opening.pageUrl);
    if (resolved === undefined) {
      continue;
    }
    const key = linkKey(resolved);
    docEventsByKey.set(key, group.events);
    const targetUrl = expectedByKey.get(key);
    if (targetUrl !== undefined) {
      const facts = pageFactsOf(targetUrl, group.events, { arrived: true });
      byKey.set(key, pickFacts(byKey.get(key), facts));
    }
  }

  // 2. SPA client-side route transitions within post-drive documents. Pre-drive documents are
  // skipped; the opening document is allowed only when pre-drive events were sliced off above.
  for (const group of docGroups) {
    if (
      group.documentId !== undefined &&
      priorDocs.has(group.documentId) &&
      !(opening.priorEventCount !== undefined && group.documentId === opening.openingDocumentId)
    ) {
      continue;
    }
    let activeKey: string | undefined;
    let activeTarget: string | undefined;
    let segment: ReticleEvent[] = [];
    const flush = (): void => {
      if (activeKey === undefined || activeTarget === undefined) {
        return;
      }
      if (!docEventsByKey.has(activeKey)) {
        const facts = pageFactsOf(activeTarget, segment, { arrived: true });
        byKey.set(activeKey, pickFacts(byKey.get(activeKey), facts));
      }
    };
    for (const event of group.events) {
      if (EventType.ROUTE_CHANGE === event.type) {
        flush();
        const resolved = resolveSameOrigin(text(event.data['to']), opening.pageUrl);
        const key = resolved === undefined ? undefined : linkKey(resolved);
        activeKey = key;
        activeTarget = key === undefined ? undefined : expectedByKey.get(key);
        segment = [];
        continue;
      }
      if (activeTarget !== undefined) {
        segment.push(event);
      }
    }
    flush();
  }

  // 3. Explicit navigations that failed to load or redirected to another page.
  for (const raw of toolCalls) {
    const call = unwrapRun(raw);
    if (ReticleTool.NAVIGATE !== call.name) {
      continue;
    }
    const args = asRecord(call.args);
    if (true === args['reload'] || args['history'] !== undefined) {
      continue;
    }
    const resolved = resolveSameOrigin(text(args['url']), opening.pageUrl);
    if (resolved === undefined) {
      continue;
    }
    const key = linkKey(resolved);
    const targetUrl = expectedByKey.get(key);
    if (targetUrl === undefined || byKey.has(key)) {
      continue;
    }
    const result = asRecord(call.result);
    const landedRaw = text(result['landedOn']);
    if (false === result['confirmed'] && landedRaw !== undefined) {
      const cleanLanded = stripReticleParams(landedRaw);
      const landedEvents = docEventsByKey.get(linkKey(cleanLanded)) ?? [];
      const facts = pageFactsOf(targetUrl, landedEvents, { arrived: false, landedOn: cleanLanded });
      byKey.set(key, facts);
      continue;
    }
    if (
      call.isError ||
      false === result['ok'] ||
      (false === result['confirmed'] && landedRaw === undefined)
    ) {
      byKey.set(key, { url: targetUrl, arrived: false, consoleErrors: [], failedRequests: [] });
    }
  }

  return opening.links.flatMap((url) => {
    const facts = byKey.get(linkKey(url));
    return facts === undefined ? [] : [facts];
  });
}

/**
 * Grade a links goal with the same fault rules `judgeSmoke` uses (`faultsOf`).
 * - Holds (`yes`) when every same-origin link on the opening page opened with no fault.
 * - Fails (`no`) when any opened link has a fault, naming each broken link and its fault/status.
 * - Undecided (`unknown`) when fewer links were opened than the page has (or the page has none),
 *   naming how many were not opened.
 */
export function gradeLinksGoal(
  opening: OpeningLinks | undefined,
  visited: readonly PageFacts[],
): GoalCheck {
  if (opening === undefined) {
    return {
      text: LINKS_GOAL_TEXT,
      verified: Verified.UNKNOWN,
      reason: `${VerifiedReason.INCONCLUSIVE}: could not read the links on the opening page`,
    };
  }
  const truncated = true === opening.truncated;
  const unread = opening.unread ?? 0;
  if (0 === opening.found) {
    if (truncated) {
      const beyond =
        0 < unread
          ? `${String(unread)} more link(s) beyond the read limit were not opened`
          : 'additional link(s) beyond the read limit were not opened';
      return {
        text: LINKS_GOAL_TEXT,
        verified: Verified.UNKNOWN,
        reason: `${VerifiedReason.INCONCLUSIVE}: no same-origin link in the first batch read; ${beyond}`,
      };
    }
    return {
      text: LINKS_GOAL_TEXT,
      verified: Verified.UNKNOWN,
      reason: `${VerifiedReason.INCONCLUSIVE}: the page has no same-origin link, so no link was opened`,
    };
  }
  const broken = visited.flatMap((link) => {
    const faults = faultsOf(link, pathOf(link.url));
    return 0 < faults.length ? [{ link, faults }] : [];
  });
  const opened = visited.length;
  const missing = Math.max(0, opening.found - opened);
  if (0 < broken.length) {
    const detail = broken.flatMap((item) => item.faults).join(' ');
    const notes = [
      ...(0 < missing ? [`${String(missing)} of ${String(opening.found)} not opened`] : []),
      ...(truncated
        ? [
            0 < unread
              ? `${String(unread)} beyond the read limit not opened`
              : 'list truncated beyond the read limit',
          ]
        : []),
    ];
    const countText =
      0 < notes.length
        ? `${String(broken.length)} of ${String(opened)} opened link(s) broken (${notes.join('; ')})`
        : `${String(broken.length)} of ${String(opening.found)} link(s) broken`;
    return {
      text: LINKS_GOAL_TEXT,
      verified: Verified.NO,
      reason: `${countText}: ${detail}`,
    };
  }
  if (truncated) {
    const readPart = 0 < missing ? `${String(missing)} read link(s) and ` : '';
    const beyondPart =
      0 < unread
        ? `${String(unread)} link(s) beyond the read limit were not opened`
        : 'additional link(s) beyond the read limit were not opened';
    return {
      text: LINKS_GOAL_TEXT,
      verified: Verified.UNKNOWN,
      reason: `${VerifiedReason.INCONCLUSIVE}: opened ${String(opened)} of ${String(opening.found)} read same-origin links; ${readPart}${beyondPart}`,
    };
  }
  if (opened < opening.found) {
    return {
      text: LINKS_GOAL_TEXT,
      verified: Verified.UNKNOWN,
      reason: `${VerifiedReason.INCONCLUSIVE}: opened ${String(opened)} of ${String(opening.found)} same-origin links; ${String(missing)} link(s) were not opened`,
    };
  }
  return {
    text: LINKS_GOAL_TEXT,
    verified: Verified.YES,
    reason: `${String(opened)} of ${String(opening.found)} link(s) opened with no fault.`,
  };
}
