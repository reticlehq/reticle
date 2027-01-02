/**
 * The drop half of a saved drag.
 *
 * A drag records its target as `args.toRef`, and a ref belongs to one page load. Replay after a
 * reload found nothing there, so the step drifted. The browser reports the target's anchor beside
 * the action result (`drop`), this module turns it into the same `by`/`value` anchor every other
 * replay step uses, and `resolveActionArgs` turns it back into a live ref on the page in front.
 */
import {
  ActionType,
  DRAG_ANCHOR_ARG,
  DRAG_TARGET_ALIAS_ARG,
  DRAG_TO_REF_ARG,
  QueryBy,
  asRecord,
  asString,
} from '@reticlehq/core';

/** The element's source location from an action result, when the framework stamped one. */
export function sourceFromResult(
  res: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const source = asRecord(res['source']);
  if (typeof source['file'] !== 'string' || typeof source['line'] !== 'number') {
    return undefined;
  }
  const out: Record<string, unknown> = { file: source['file'], line: source['line'] };
  if ('number' === typeof source['column']) {
    out['column'] = source['column'];
  }
  return out;
}

/** A drag's recorded arguments, with its `toRef` replaced by the target anchor when one was saved. */
export function anchoredDragTarget(
  action: string,
  res: Record<string, unknown>,
  actArgs: Record<string, unknown>,
): Record<string, unknown> {
  if (ActionType.DRAG !== action) {
    return actArgs;
  }
  const to = dropAnchor(asRecord(res['drop']));
  if (to === undefined) {
    return actArgs;
  }
  const next = { ...actArgs };
  delete next[DRAG_TO_REF_ARG];
  delete next[DRAG_TARGET_ALIAS_ARG];
  next[DRAG_ANCHOR_ARG] = to;
  return next;
}

/** A drag's saved drop anchor, in the same `by`/`value` shape every replay anchor uses. */
function dropAnchor(drop: Record<string, unknown>): Record<string, unknown> | undefined {
  const testid = asString(drop['testid']);
  const shared = 'number' === typeof drop['testidOf'] && 1 < drop['testidOf'];
  const role = asString(drop['role']);
  const name = asString(drop['name']);
  const named = role !== undefined && name !== undefined;
  if (testid !== undefined && !(shared && named)) {
    return { by: QueryBy.TESTID, value: testid };
  }
  if (named) {
    const out: Record<string, unknown> = { by: QueryBy.ROLE, value: role, name };
    if ('number' === typeof drop['nth'] && 'number' === typeof drop['of']) {
      out['nth'] = drop['nth'];
      out['of'] = drop['of'];
    }
    return out;
  }
  const component = asString(drop['component']);
  const source = sourceFromResult(drop);
  if (component === undefined && source === undefined) {
    return undefined;
  }
  const out: Record<string, unknown> = { by: QueryBy.COMPONENT };
  if (component !== undefined) {
    out['component'] = component;
  }
  if (source !== undefined) {
    out['source'] = source;
  }
  return out;
}
