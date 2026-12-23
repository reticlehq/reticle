/**
 * The drop target of a drag, captured while it is still mounted.
 *
 * A saved flow must not keep `args.toRef`: a ref belongs to one page load. The anchor is reported
 * beside the action result and replay resolves it on the next page (#1838).
 */
import { DRAG_TARGET_ALIAS_ARG, DRAG_TO_REF_ARG } from '@reticlehq/core/page';
import { anchorOf, type CapturedAnchor } from './action-report.js';
import { refs } from '@/dom/addressing/refs.js';
import { isActionTarget } from '@/dom/realm.js';

function asString(value: unknown): string {
  return 'string' === typeof value ? value : '';
}

/** The drop target's anchor, or undefined for a free drag or a target that did not resolve. */
export function capturedDrop(args: Record<string, unknown>): CapturedAnchor | undefined {
  const named = asString(args[DRAG_TO_REF_ARG]);
  const toRef = '' !== named ? named : asString(args[DRAG_TARGET_ALIAS_ARG]);
  if ('' === toRef) {
    return undefined;
  }
  const resolved = refs.resolve(toRef);
  if (!isActionTarget(resolved)) {
    return undefined;
  }
  return anchorOf(resolved);
}
