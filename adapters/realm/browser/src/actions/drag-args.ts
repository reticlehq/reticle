/**
 * The arguments `drag` reads, kept apart from the action dispatch so the 1000-line cap on
 * `actions.ts` is not the reason a guard goes missing.
 */
import { ACT_POINT_ARG, DRAG_TO_POINT_ARG, DRAG_TO_REF_ARG } from '@reticlehq/core/page';

/** The drag arguments that are not shared with another action. */
export const DRAG_BY_ARG = 'by';
export const DRAG_TARGET_ALIAS_ARG = 'target';
export const DRAG_DATA_ARG = 'data';
const DRAG_BUTTON_ARG = 'button';
const DRAG_MODIFIERS_ARG = 'modifiers';

/** Keys `drag` reads; anything else used to be dropped while the call reported success. */
const DRAG_ARG_KEYS: ReadonlySet<string> = new Set([
  DRAG_TO_REF_ARG,
  DRAG_TARGET_ALIAS_ARG,
  DRAG_DATA_ARG,
  DRAG_BY_ARG,
  ACT_POINT_ARG,
  DRAG_TO_POINT_ARG,
  DRAG_BUTTON_ARG,
  DRAG_MODIFIERS_ARG,
]);

/** The ref a `drag` names as its drop target, under either spelling; '' when it names none. */
export function dragTargetRef(args: Record<string, unknown>): string {
  const named = asString(args[DRAG_TO_REF_ARG]);
  return '' !== named ? named : asString(args[DRAG_TARGET_ALIAS_ARG]);
}

function asString(value: unknown, fallback = ''): string {
  return 'string' === typeof value && 0 !== value.length ? value : fallback;
}

function asFiniteNumber(raw: unknown): number | undefined {
  return 'number' === typeof raw && Number.isFinite(raw) ? raw : undefined;
}

/**
 * A pixel offset, or undefined when the call did not name one.
 *
 * A swipe or a slider moves by a distance, not onto another element. `{ by: { x, y } }` is that
 * distance from the drag point. A value that is not two finite numbers is a refused call, not a
 * drag of zero.
 */
function dragOffset(value: unknown): { x: number; y: number } | undefined {
  if (undefined === value) {
    return undefined;
  }
  if (null === value || 'object' !== typeof value || Array.isArray(value)) {
    throw new Error('drag by must be args.by: { x, y }, both finite numbers');
  }
  const fields = value as Record<string, unknown>;
  const x = asFiniteNumber(fields['x']);
  const y = asFiniteNumber(fields['y']);
  if (undefined === x || undefined === y) {
    throw new Error('drag by must be args.by: { x, y }, both finite numbers');
  }
  return { x, y };
}

/**
 * Refuse a drag argument this action would ignore, before any pointer event.
 *
 * `genericKeys` is the set every action accepts (allowOccluded, the consent flag, native input,
 * holdMs); the caller owns it because upload reads the same set.
 */
export function assertDragArgs(
  args: Record<string, unknown>,
  genericKeys: ReadonlySet<string>,
): { x: number; y: number } | undefined {
  const dropped = Object.keys(args).filter(
    (key) => !DRAG_ARG_KEYS.has(key) && !genericKeys.has(key),
  );
  if (0 < dropped.length) {
    throw new Error(
      `drag does not read ${dropped.join(', ')}. Name a drop target as args.toRef ` +
        '(alias: args.target), or a pixel offset as args.by: { x, y }.',
    );
  }
  const by = dragOffset(args[DRAG_BY_ARG]);
  if (undefined !== by && '' !== dragTargetRef(args)) {
    throw new Error('drag takes a drop target or a pixel offset, not both');
  }
  return by;
}
