/**
 * The drop target of a drag, captured while it is still mounted.
 *
 * A saved flow must not keep `args.toRef`: a ref belongs to one page load. The anchor is reported
 * beside the action result and replay resolves it on the next page (#1838).
 */
import { dragTargetRef } from './drag-args.js';
import { anchorOf, type CapturedAnchor } from './action-report.js';
import { refs } from '@/dom/addressing/refs.js';
import { isActionTarget } from '@/dom/realm.js';

/** The drop target's anchor, or undefined for a free drag or a target that did not resolve. */
export function capturedDrop(args: Record<string, unknown>): CapturedAnchor | undefined {
  const toRef = dragTargetRef(args);
  if ('' === toRef) {
    return undefined;
  }
  const resolved = refs.resolve(toRef);
  if (!isActionTarget(resolved)) {
    return undefined;
  }
  return anchorOf(resolved);
}
