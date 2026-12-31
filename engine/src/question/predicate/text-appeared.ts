/**
 * A text check that holds when the text showed at any time in the window.
 *
 * The default text check reads the live page. A toast that mounts and unmounts while a request is
 * pending is gone by the time `act_and_wait` grades, so that check reports it absent even though
 * the window recorded the text (#2328). `appeared: true` also accepts a matching DOM observation
 * in the window.
 */

import { ElementState, EventType, type ReticleEvent } from '@reticlehq/core';
import { evalElement, textPredicateQuery, withTextProperty } from './predicate-element.js';
import type { Predicate, EvalResult } from './predicate-eval.js';
import type { PredicateSession } from './predicate-session.js';
import type { Baselines } from './predicate.js';

const TEXT_APPEARED_ASSERTION = 'text.appeared';

type TextPredicate = Extract<Predicate, { kind: 'text' }>;

/** Evaluate a text predicate, including the live page and, when asked, the window. */
export async function evalTextPredicate(
  session: PredicateSession,
  predicate: TextPredicate,
  events: readonly ReticleEvent[],
  diagnose: boolean,
  baselines?: Baselines,
): Promise<EvalResult> {
  // `scope` passes straight through: the text predicate has always been an element query with
  // only `text` filled in, so scoping it needs the field, not a second code path.
  const query = textPredicateQuery(predicate, session.sdkVersion);
  const found = await evalElement(
    session,
    query,
    true === predicate.visible ? ElementState.VISIBLE : undefined,
    predicate.absent ?? false,
    diagnose,
    // A property is judged on the whole text, for an absence too: there only a match that
    // satisfies it fails the check, and the matches come back re-bounded.
    undefined !== predicate.satisfies,
    true === predicate.absent ? predicate.satisfies : undefined,
  );
  const judged =
    undefined === predicate.satisfies || true === predicate.absent
      ? found
      : withTextProperty(
          found,
          predicate.satisfies,
          JSON.stringify(query),
          baselines?.get(predicate),
        );
  if (true !== predicate.appeared) {
    return judged;
  }
  if (judged.pass || judged.inconclusive !== undefined) {
    return judged;
  }
  const seen = textAppearedInWindow(events, predicate);
  if (seen === undefined) {
    return judged;
  }
  return {
    pass: true,
    evidence: seen,
    assertion: TEXT_APPEARED_ASSERTION,
  };
}

/**
 * The first window observation that carries `contains`, or undefined.
 *
 * A scoped check stays on the live page: a window event does not say which subtree it came from
 * with enough certainty to honour `scope`. `visible: true` accepts only `visible.shown`, because a
 * text mutation does not say the node was painted.
 */
export function textAppearedInWindow(
  events: readonly ReticleEvent[],
  predicate: Pick<TextPredicate, 'contains' | 'ignoreCase' | 'visible' | 'scope'>,
): { type: string; text: string } | undefined {
  const needle = predicate.contains;
  if (undefined === needle || 0 === needle.length) {
    return undefined;
  }
  if (predicate.scope !== undefined) {
    return undefined;
  }
  for (const event of events) {
    const text = appearedTextOf(event, true === predicate.visible);
    if (text === undefined) {
      continue;
    }
    if (textHolds(text, needle, true === predicate.ignoreCase)) {
      return { type: event.type, text };
    }
  }
  return undefined;
}

function appearedTextOf(event: ReticleEvent, visibleOnly: boolean): string | undefined {
  if (visibleOnly) {
    return EventType.VISIBLE_SHOWN === event.type ? stringField(event.data['name']) : undefined;
  }
  if (EventType.DOM_TEXT === event.type) {
    return stringField(event.data['text']) ?? stringField(event.data['old']);
  }
  if (
    EventType.DOM_ADDED === event.type ||
    EventType.DOM_REMOVED === event.type ||
    EventType.VISIBLE_SHOWN === event.type
  ) {
    return stringField(event.data['name']);
  }
  return undefined;
}

function stringField(value: unknown): string | undefined {
  return 'string' === typeof value && value.length > 0 ? value : undefined;
}

function textHolds(haystack: string, needle: string, ignoreCase: boolean): boolean {
  if (ignoreCase) {
    return haystack.toLowerCase().includes(needle.toLowerCase());
  }
  return haystack.includes(needle);
}
