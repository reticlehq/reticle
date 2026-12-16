import { ContradictionKind, EventType, type ReticleEvent } from '@reticlehq/core';
import { pageNumber, pageRequest } from './contradiction-evidence.js';
import type { OwnContradiction } from './contradiction-types.js';

/**
 * The page label moved and the request did not.
 *
 * Measured on a real payments dashboard: "Next" relabels the table "Page 2 of 6" and the app
 * refetches `GET /payments?page=1`, so 103 of 128 rows can never be reached. Every channel looks
 * healthy on its own: the request is a 200, the label changed, the table rendered rows. The
 * disagreement is between the label and the query string.
 *
 * Fires only on direct evidence, never on a guess: the window must show the label's page number
 * changing AND a GET to the same endpoint carrying the same page parameter the last one carried.
 * Client-side paging that fetches nothing is legitimate and stays silent.
 */

/**
 * @param prior events before the window: where the last page request to each endpoint is learned.
 */
export function findStalledPagination(
  events: readonly ReticleEvent[],
  prior: readonly ReticleEvent[] = [],
): OwnContradiction[] {
  const moved = events.flatMap((event) => {
    if (event.type !== EventType.DOM_TEXT) {
      return [];
    }
    const now = pageNumber(event.data['text']);
    const before = pageNumber(event.data['old']);
    return now !== undefined && before !== undefined && now !== before ? [{ before, now }] : [];
  });
  const label = moved[0];
  if (label === undefined) {
    return [];
  }

  const last = new Map<string, { param: string; value: string; query: string }>();
  for (const event of prior) {
    const request = pageRequest(event);
    if (request !== undefined) {
      last.set(request.path, request);
    }
  }
  for (const event of events) {
    const request = pageRequest(event);
    if (request === undefined) {
      continue;
    }
    const previous = last.get(request.path);
    if (
      previous !== undefined &&
      previous.param === request.param &&
      previous.value === request.value &&
      previous.query === request.query
    ) {
      return [
        {
          kind: ContradictionKind.PAGINATION_NOT_FETCHED,
          claim: `the page label moved from ${String(label.before)} to ${String(label.now)}`,
          counter: `the app asked ${request.path} for ${request.param}=${request.value} again — the same page it already had`,
          detail: `${String(event.data['url'])} — the rows shown are still the earlier page, so everything past it cannot be reached`,
        },
      ];
    }
    last.set(request.path, request);
  }
  return [];
}
