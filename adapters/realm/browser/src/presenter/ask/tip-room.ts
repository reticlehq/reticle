/**
 * Where the pointer tip (or a card at the pointer) goes, so that it covers no other part of Reticle
 * and stays on the screen.
 *
 * The tip sat right of the pointer and below it, always. A step near the control panel's corner
 * put the tip over the panel, and a step near the right edge put it off the screen. Pure: the
 * caller measures, this decides.
 */

export const TipSide = {
  RIGHT_BELOW: 'right-below',
  LEFT_BELOW: 'left-below',
  RIGHT_ABOVE: 'right-above',
  LEFT_ABOVE: 'left-above',
} as const;
export type TipSide = (typeof TipSide)[keyof typeof TipSide];

/** How far the tip sits from the pointer, as the tip's CSS places it. */
export const TIP_GAP = { X: 22, Y: 24 } as const;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const ORDER = [TipSide.RIGHT_BELOW, TipSide.LEFT_BELOW, TipSide.RIGHT_ABOVE, TipSide.LEFT_ABOVE];

function boxAt(
  side: TipSide,
  at: { x: number; y: number },
  size: { width: number; height: number },
  gap: { X: number; Y: number },
): Box {
  const left =
    TipSide.RIGHT_BELOW === side || TipSide.RIGHT_ABOVE === side
      ? at.x + gap.X
      : at.x - gap.X - size.width;
  const top =
    TipSide.RIGHT_BELOW === side || TipSide.LEFT_BELOW === side
      ? at.y + gap.Y
      : at.y - gap.Y - size.height;
  return { left, top, right: left + size.width, bottom: top + size.height };
}

/** How much of `a` lies on `b`, in square pixels. */
function covered(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return 0 < w && 0 < h ? w * h : 0;
}

/**
 * The first side where the tip is on the screen and on no obstacle; else the side that covers
 * least (off the screen counts as covered).
 */
export function tipRoom(
  at: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  obstacles: readonly Box[],
  gap: { X: number; Y: number } = TIP_GAP,
): TipSide {
  const screen: Box = { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
  const area = size.width * size.height;
  let best: TipSide = TipSide.RIGHT_BELOW;
  let least = Number.POSITIVE_INFINITY;
  for (const side of ORDER) {
    const box = boxAt(side, at, size, gap);
    const off = area - covered(box, screen);
    const over = obstacles.reduce((sum, o) => sum + covered(box, o), 0);
    const cost = off + over;
    if (0 === cost) {
      return side;
    }
    if (cost < least) {
      least = cost;
      best = side;
    }
  }
  return best;
}
