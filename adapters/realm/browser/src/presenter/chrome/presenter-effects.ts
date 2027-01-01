import { ActionType } from '@reticlehq/core';
import { nativeSetTimeout } from '@/timers/native/native-timers.js';

/**
 * Synthetic-cursor + click effects - the visible "the agent is acting here" motion. Pure DOM helpers;
 * each is a no-op when its element is absent, because the panel may not be mounted.
 */

/** Fly the synthetic cursor to a viewport point and show it. */
export function moveCursor(cursor: HTMLElement | undefined, x: number, y: number): void {
  if (cursor === undefined) return;
  cursor.setAttribute('data-on', '1');
  cursor.style.transform = `translate(${String(x)}px, ${String(y)}px)`;
}

/** Briefly draw the green focus ring around an element's box, then fade it. */
export function ringAround(ring: HTMLElement | undefined, rect: DOMRect): void {
  if (ring === undefined) return;
  ring.style.left = `${String(rect.left - 4)}px`;
  ring.style.top = `${String(rect.top - 4)}px`;
  ring.style.width = `${String(rect.width + 8)}px`;
  ring.style.height = `${String(rect.height + 8)}px`;
  ring.setAttribute('data-on', '1');
  nativeSetTimeout(() => ring.setAttribute('data-on', '0'), 700);
}

/** Spawn a one-shot click ripple at a viewport point (self-removing). */
export function spawnRipple(root: HTMLElement | undefined, x: number, y: number): void {
  if (root === undefined) return;
  const r = document.createElement('div');
  r.setAttribute('data-reticle-ripple', '');
  r.style.left = `${String(x)}px`;
  r.style.top = `${String(y)}px`;
  root.appendChild(r);
  nativeSetTimeout(() => r.remove(), 520);
}

/** Pace for the human so an action is watchable, not instant. */
export function pace(ms: number): Promise<void> {
  return new Promise((res) => nativeSetTimeout(res, ms));
}

/*
 * Reticle's pointer: the one a person sees move when Reticle acts, in a page and on the screen.
 *
 * The computer realm drew a dark arrow with an edge whose orange and blue colours turn round it,
 * and the browser drew a white ring. One agent that drove a page and an app in one task showed two
 * different pointers, so the browser now draws the computer's arrow, from the same outline. The
 * tip is the point the pointer goes to.
 */
/** The outline of the arrow from its tip, in points: the same as `ArrowView` in hud.swift. */
export const POINTER_OUTLINE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 21],
  [5.6, 16],
  [9.4, 24.6],
  [13, 23],
  [9.2, 14.6],
  [16.4, 14.6],
];

/** Room round the outline for the edge, so the tip sits this far inside the box. */
export const POINTER_MARGIN = 3;
/** One turn of the edge colours, as the computer pointer turns them. */
const TURN = '2s';
const EDGE_ID = 'reticle-pointer-edge';

/** The arrow, as SVG markup with no text in it. */
export function pointerHtml(): string {
  const points = POINTER_OUTLINE.map(([x, y]) => `${String(x)},${String(y)}`).join(' ');
  const m = POINTER_MARGIN;
  return (
    `<svg width="${String(16.4 + 2 * m)}" height="${String(24.6 + 2 * m)}" ` +
    `viewBox="${String(-m)} ${String(-m)} ${String(16.4 + 2 * m)} ${String(24.6 + 2 * m)}" aria-hidden="true">` +
    `<defs><linearGradient id="${EDGE_ID}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" style="stop-color:var(--reticle-pointer-edge-a)"/>` +
    `<stop offset=".5" style="stop-color:var(--reticle-pointer-edge-b)"/>` +
    `<stop offset="1" style="stop-color:var(--reticle-pointer-edge-a)"/>` +
    `<animateTransform attributeName="gradientTransform" type="rotate" from="0 .5 .5" to="360 .5 .5" dur="${TURN}" repeatCount="indefinite"/>` +
    `</linearGradient></defs>` +
    `<polygon data-reticle-pointer-body points="${points}" fill="var(--reticle-pointer-fill)" ` +
    `stroke="url(#${EDGE_ID})" stroke-width="var(--reticle-pointer-edge-width)" stroke-linejoin="round"/>` +
    `</svg>`
  );
}

/** The click ripple, only for the actions a person would see as a click. */
export function rippleIfClick(
  root: HTMLElement | undefined,
  action: string,
  x: number,
  y: number,
): void {
  if (
    ActionType.CLICK === action ||
    ActionType.DBLCLICK === action ||
    ActionType.SUBMIT === action
  ) {
    spawnRipple(root, x, y);
  }
}

/** The pointer, its ripple and the ring round the element: the same in a page and on the screen. */
export const POINTER_CSS: string = `
[data-reticle-cursor]{position:fixed;top:0;left:0;margin:-3px 0 0 -3px;line-height:0;pointer-events:none;
  z-index:2147483646;opacity:0;filter:drop-shadow(0 2px 5px rgba(0,0,0,.45));
  transition:transform .32s cubic-bezier(.22,1,.36,1),opacity .2s ease;}
[data-reticle-cursor][data-on="1"]{opacity:1;}
/* A ring spreads from the tip when the pointer acts, as on the screen. */
[data-reticle-ripple]{position:fixed;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;
  border:2px solid var(--reticle-pointer-ring);background:transparent;pointer-events:none;z-index:2147483645;
  animation:reticle-ripple .45s ease-out forwards;}
@keyframes reticle-ripple{from{transform:scale(.5);opacity:.7}to{transform:scale(4);opacity:0}}
[data-reticle-ring]{position:fixed;pointer-events:none;z-index:2147483644;border:1px solid rgba(255,255,255,.55);border-radius:6px;
  box-shadow:none;opacity:0;transition:opacity .15s ease;}
[data-reticle-ring][data-on="1"]{opacity:1;}
`;
