import { describe, expect, it } from 'vitest';
import { EventType, NetInitiator, ReticleTool, Verified, type ReticleEvent } from '@reticlehq/core';
import {
  LINKS_GOAL_TEXT,
  asksToCheckLinks,
  faultsOf,
  gradeLinksGoal,
  linkFactsFromDrive,
  linksToOpen,
  pageFactsOf,
  pathOf,
  stripReticleParams,
  type OpeningLinks,
} from './goals-links.js';
import type { ToolOutcome } from './harness.js';

const STATUS_CODES_URL = 'https://the-internet.herokuapp.com/status_codes';

let seq = 0;
function event(type: string, data: Record<string, unknown>, documentId?: string): ReticleEvent {
  seq += 1;
  return {
    t: seq,
    seq,
    type,
    sessionId: 'lease-1',
    ...(documentId === undefined ? {} : { documentId }),
    data,
  } as ReticleEvent;
}

const docLoad = (url: string, status: number, documentId: string): ReticleEvent =>
  event(
    EventType.NET_REQUEST,
    { method: 'GET', url, status, ok: status < 400, initiator: NetInitiator.DOCUMENT },
    documentId,
  );

describe('asksToCheckLinks: a check-only task that asks about links', () => {
  it('matches check-only link tasks, including Reticle Desktop Try-one wording', () => {
    for (const task of [
      'Check every link on a page',
      'Check every link on this page',
      'Check every link',
      'Check all links',
      'Check all the links on https://the-internet.herokuapp.com/status_codes',
      'Open https://the-internet.herokuapp.com/status_codes and check every link',
      'Visit https://example.com, then check all links on the page',
      'Find broken links',
      'Find broken links on this page',
      'Find any dead links on https://example.com',
      'Check for broken links',
      'Verify every link works',
      'Make sure no links are broken',
      'Check the links on this page',
    ]) {
      expect(asksToCheckLinks(task), task).toBe(true);
    }
  });

  it('rejects tasks that act first, ask about text, or count links', () => {
    for (const task of [
      undefined,
      'Sign in and check every link on the dashboard',
      'Open the Settings tab and check all links',
      'Click "Links" and find broken links',
      'Add a todo and check every link',
      'Open https://example.com and check that the page says "Example Domain"',
      'Check that the page says "find broken links"',
      'Check that every link says "Read more"',
      'Check that both links are disabled',
      'Check that there are 4 links on the page',
      'Open the book "Tipping the Velvet" and check that its price is "£53.74"',
      'Check all links and ensure login works',
      'Check every link and verify the cart says 2 items',
    ]) {
      expect(asksToCheckLinks(task), String(task)).toBe(false);
    }
  });
});

describe('stripping Reticle lease parameters from URLs', () => {
  it('drops __reticle_* parameters and keeps the app query', () => {
    expect(
      stripReticleParams(
        'https://the-internet.herokuapp.com/status_codes/404?tab=all&__reticle_session=lease-1&__reticle_project=p',
      ),
    ).toBe('https://the-internet.herokuapp.com/status_codes/404?tab=all');
    expect(
      pathOf('https://the-internet.herokuapp.com/status_codes/404?__reticle_session=lease-1'),
    ).toBe('/status_codes/404');
  });

  it('filters out self links even when the opening URL carries lease parameters', () => {
    const picked = linksToOpen(
      `${STATUS_CODES_URL}?__reticle_session=lease-1&__reticle_project=p`,
      [
        { name: 'Self', href: '/status_codes' },
        { name: '200', href: 'status_codes/200' },
        { name: '404', href: 'status_codes/404' },
        { name: 'External', href: 'https://github.com/tourdedave/the-internet' },
        { name: 'Sign out', href: '/logout' },
      ],
      Number.POSITIVE_INFINITY,
    );
    expect(picked).toEqual({
      open: [`${STATUS_CODES_URL}/200`, `${STATUS_CODES_URL}/404`],
      found: 2,
    });
  });
});

describe('grading the links goal with faultsOf', () => {
  const opening: OpeningLinks = {
    pageUrl: STATUS_CODES_URL,
    links: [
      `${STATUS_CODES_URL}/200`,
      `${STATUS_CODES_URL}/301`,
      `${STATUS_CODES_URL}/404`,
      `${STATUS_CODES_URL}/500`,
    ],
    found: 4,
    priorDocuments: new Set(['doc-start']),
    priorEventCount: 1,
  };

  it('fails as a decided no naming each broken link and its HTTP status (#2836)', () => {
    const events: ReticleEvent[] = [
      docLoad(STATUS_CODES_URL, 200, 'doc-start'),
      docLoad(`${STATUS_CODES_URL}/200?__reticle_session=lease-1`, 200, 'doc-200'),
      docLoad(`${STATUS_CODES_URL}/301?__reticle_session=lease-1`, 301, 'doc-301'),
      docLoad(`${STATUS_CODES_URL}/404?__reticle_session=lease-1`, 404, 'doc-404'),
      docLoad(`${STATUS_CODES_URL}/500?__reticle_session=lease-1`, 500, 'doc-500'),
    ];
    const visited = linkFactsFromDrive(opening, events);
    expect(visited).toHaveLength(4);
    const check = gradeLinksGoal(opening, visited);
    expect(check.text).toBe(LINKS_GOAL_TEXT);
    expect(check.verified).toBe(Verified.NO);
    expect(check.reason).toContain('2 of 4 link(s) broken');
    expect(check.reason).toContain('/status_codes/404');
    expect(check.reason).toContain('HTTP 404');
    expect(check.reason).toContain('/status_codes/500');
    expect(check.reason).toContain('HTTP 500');
    expect(check.reason).not.toContain('/status_codes/200');
    expect(check.reason).not.toContain('/status_codes/301');
  });

  it('holds when every same-origin link opens with no HTTP error, console error, or failed request', () => {
    const cleanOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/about', 'http://localhost:5173/pricing'],
      found: 2,
      priorDocuments: new Set(['doc-0']),
      priorEventCount: 1,
    };
    const events: ReticleEvent[] = [
      docLoad('http://localhost:5173/', 200, 'doc-0'),
      docLoad('http://localhost:5173/about', 200, 'doc-1'),
      docLoad('http://localhost:5173/pricing', 200, 'doc-2'),
    ];
    const check = gradeLinksGoal(cleanOpening, linkFactsFromDrive(cleanOpening, events));
    expect(check).toEqual({
      text: LINKS_GOAL_TEXT,
      verified: Verified.YES,
      reason: '2 of 2 link(s) opened with no fault.',
    });
  });

  it('is undecided when the drive opened fewer links than the page has, naming how many were not opened', () => {
    const events: ReticleEvent[] = [
      docLoad(STATUS_CODES_URL, 200, 'doc-start'),
      docLoad(`${STATUS_CODES_URL}/200`, 200, 'doc-200'),
      docLoad(`${STATUS_CODES_URL}/301`, 301, 'doc-301'),
    ];
    const check = gradeLinksGoal(opening, linkFactsFromDrive(opening, events));
    expect(check.verified).toBe(Verified.UNKNOWN);
    expect(check.reason).toContain('opened 2 of 4 same-origin links');
    expect(check.reason).toContain('2 link(s) were not opened');
  });

  it('ignores document loads recorded before this drive started (for example surveyApp or an earlier drive)', () => {
    const priorOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/a', 'http://localhost:5173/b'],
      found: 2,
      priorDocuments: new Set(['doc-0', 'doc-survey-a', 'doc-survey-b']),
      priorEventCount: 3,
    };
    const events: ReticleEvent[] = [
      docLoad('http://localhost:5173/', 200, 'doc-0'),
      docLoad('http://localhost:5173/a', 200, 'doc-survey-a'),
      docLoad('http://localhost:5173/b', 200, 'doc-survey-b'),
      docLoad('http://localhost:5173/a', 200, 'doc-drive-a'),
    ];
    const check = gradeLinksGoal(priorOpening, linkFactsFromDrive(priorOpening, events));
    expect(check.verified).toBe(Verified.UNKNOWN);
    expect(check.reason).toContain('opened 1 of 2 same-origin links');
    expect(check.reason).toContain('1 link(s) were not opened');
  });

  it('fails on console errors, failed subresource requests, failed document requests, and unconfirmed navigations', () => {
    const appOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: [
        'http://localhost:5173/console-boom',
        'http://localhost:5173/api-500',
        'http://localhost:5173/doc-err',
        'http://localhost:5173/dead-nav',
      ],
      found: 4,
    };
    const events: ReticleEvent[] = [
      docLoad('http://localhost:5173/console-boom', 200, 'd-1'),
      event(EventType.CONSOLE_ERROR, { message: 'ReferenceError: boom' }, 'd-1'),
      docLoad('http://localhost:5173/api-500', 200, 'd-2'),
      event(
        EventType.NET_REQUEST,
        { method: 'GET', url: 'http://localhost:5173/api/data', status: 500 },
        'd-2',
      ),
      event(
        EventType.NET_REQUEST,
        {
          method: 'GET',
          url: 'http://localhost:5173/doc-err',
          status: 0,
          error: 'net::ERR_CONNECTION_REFUSED',
          initiator: NetInitiator.DOCUMENT,
        },
        'd-3',
      ),
    ];
    const toolCalls: ToolOutcome[] = [
      {
        id: 'n1',
        name: ReticleTool.NAVIGATE,
        args: { url: '/dead-nav' },
        result: { ok: true, confirmed: false },
        isError: false,
      },
    ];
    const visited = linkFactsFromDrive(appOpening, events, toolCalls);
    expect(visited).toHaveLength(4);
    const check = gradeLinksGoal(appOpening, visited);
    expect(check.verified).toBe(Verified.NO);
    expect(check.reason).toContain('4 of 4 link(s) broken');
    expect(check.reason).toContain('Console error on /console-boom: ReferenceError: boom');
    expect(check.reason).toContain(
      'Failed request on /api-500: GET http://localhost:5173/api/data: HTTP 500',
    );
    expect(check.reason).toContain('/doc-err did not open: net::ERR_CONNECTION_REFUSED.');
    expect(check.reason).toContain(
      '/dead-nav did not open: it did not load, or Reticle could not connect to it.',
    );
  });

  it('returns no facts (undecided) when priorEventCount is larger than the event list', () => {
    const staleOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/a', 'http://localhost:5173/b'],
      found: 2,
      priorEventCount: 5,
    };
    const events: ReticleEvent[] = [
      docLoad('http://localhost:5173/a', 200, 'doc-a'),
      docLoad('http://localhost:5173/b', 404, 'doc-b'),
    ];
    const visited = linkFactsFromDrive(staleOpening, events);
    expect(visited).toEqual([]);
    const check = gradeLinksGoal(staleOpening, visited);
    expect(check.verified).toBe(Verified.UNKNOWN);
    expect(check.reason).toContain('opened 0 of 2 same-origin links');
  });

  it('ignores route-change events on documents recorded in priorDocuments', () => {
    const withoutCount: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/about'],
      found: 1,
      priorDocuments: new Set(['doc-prior']),
    };
    const priorRouteEvents: ReticleEvent[] = [
      event(
        EventType.ROUTE_CHANGE,
        { from: 'http://localhost:5173/', to: 'http://localhost:5173/about' },
        'doc-prior',
      ),
    ];
    expect(linkFactsFromDrive(withoutCount, priorRouteEvents)).toEqual([]);
    expect(
      gradeLinksGoal(withoutCount, linkFactsFromDrive(withoutCount, priorRouteEvents)).verified,
    ).toBe(Verified.UNKNOWN);

    const withDifferentOpeningDoc: OpeningLinks = {
      ...withoutCount,
      openingDocumentId: 'doc-spa',
      priorEventCount: 0,
    };
    expect(linkFactsFromDrive(withDifferentOpeningDoc, priorRouteEvents)).toEqual([]);
  });

  it('stays undecided when the opening link query was truncated, naming unread links', () => {
    const truncatedOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/a', 'http://localhost:5173/b'],
      found: 2,
      truncated: true,
      unread: 50,
    };
    const events: ReticleEvent[] = [
      docLoad('http://localhost:5173/a', 200, 'doc-a'),
      docLoad('http://localhost:5173/b', 200, 'doc-b'),
    ];
    const check = gradeLinksGoal(truncatedOpening, linkFactsFromDrive(truncatedOpening, events));
    expect(check.verified).toBe(Verified.UNKNOWN);
    expect(check.reason).toContain('50');
    expect(check.reason).toContain('not opened');

    const emptyFirstBatch: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: [],
      found: 0,
      truncated: true,
      unread: 50,
    };
    const emptyCheck = gradeLinksGoal(emptyFirstBatch, []);
    expect(emptyCheck.verified).toBe(Verified.UNKNOWN);
    expect(emptyCheck.reason).toContain('50');
    expect(emptyCheck.reason).toContain('not opened');

    const withBroken = gradeLinksGoal(
      truncatedOpening,
      linkFactsFromDrive(truncatedOpening, [
        docLoad('http://localhost:5173/a', 404, 'doc-a'),
        docLoad('http://localhost:5173/b', 200, 'doc-b'),
      ]),
    );
    expect(withBroken.verified).toBe(Verified.NO);
    expect(withBroken.reason).toContain('/a');
    expect(withBroken.reason).toContain('50');
  });

  it('tracks SPA client-side route transitions and catches console or API faults on them', () => {
    const spaOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/about', 'http://localhost:5173/broken'],
      found: 2,
      priorDocuments: new Set(['doc-spa']),
      openingDocumentId: 'doc-spa',
      priorEventCount: 1,
    };
    const events: ReticleEvent[] = [
      docLoad('http://localhost:5173/', 200, 'doc-spa'),
      event(
        EventType.ROUTE_CHANGE,
        { from: 'http://localhost:5173/', to: 'http://localhost:5173/about' },
        'doc-spa',
      ),
      event(
        EventType.ROUTE_CHANGE,
        { from: 'http://localhost:5173/about', to: 'http://localhost:5173/broken' },
        'doc-spa',
      ),
      event(EventType.CONSOLE_ERROR, { message: 'TypeError: null' }, 'doc-spa'),
    ];
    const visited = linkFactsFromDrive(spaOpening, events);
    expect(visited).toHaveLength(2);
    const check = gradeLinksGoal(spaOpening, visited);
    expect(check.verified).toBe(Verified.NO);
    expect(check.reason).toContain('1 of 2 link(s) broken');
    expect(check.reason).toContain('Console error on /broken: TypeError: null');
  });

  it('treats a redirected link that lands on a clean page as opened without fault', () => {
    const redirectOpening: OpeningLinks = {
      pageUrl: 'http://localhost:5173/',
      links: ['http://localhost:5173/old'],
      found: 1,
    };
    const events: ReticleEvent[] = [docLoad('http://localhost:5173/new', 200, 'doc-new')];
    const toolCalls: ToolOutcome[] = [
      {
        id: 'n1',
        name: ReticleTool.NAVIGATE,
        args: { url: '/old' },
        result: { ok: true, confirmed: false, landedOn: 'http://localhost:5173/new' },
        isError: false,
      },
    ];
    const check = gradeLinksGoal(
      redirectOpening,
      linkFactsFromDrive(redirectOpening, events, toolCalls),
    );
    expect(check.verified).toBe(Verified.YES);
  });

  it('reports undecided when the page has no same-origin links or links could not be read', () => {
    const empty: OpeningLinks = { pageUrl: 'https://example.com/', links: [], found: 0 };
    expect(gradeLinksGoal(empty, []).verified).toBe(Verified.UNKNOWN);
    expect(gradeLinksGoal(empty, []).reason).toContain('no same-origin link');
    expect(gradeLinksGoal(undefined, []).verified).toBe(Verified.UNKNOWN);
    expect(gradeLinksGoal(undefined, []).reason).toContain('could not read the links');
  });

  it('uses the same faultsOf output as judgeSmoke', () => {
    const facts = pageFactsOf(
      `${STATUS_CODES_URL}/404`,
      [docLoad(`${STATUS_CODES_URL}/404`, 404, 'doc-404')],
      { arrived: true },
    );
    expect(faultsOf(facts, '/status_codes/404')).toEqual([
      '/status_codes/404 did not open: the server answered HTTP 404.',
    ]);
  });
});
