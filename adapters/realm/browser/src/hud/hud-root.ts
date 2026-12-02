/** On the control panel's root element. With `data-reticle-overlay`, which scopes the design tokens
 * and keeps every HUD node out of what Reticle reads from a page. */
export const HUD_ROOT_ATTR = 'data-reticle-panel';

/**
 * Where the capsule sits: the bottom centre of the screen (the computer), the bottom right (a page),
 * or a corner the realm moves it to when it acts on a point under it.
 */
export const HudPlace = {
  CENTER: 'center',
  RIGHT: 'right',
  BOTTOM_LEFT: 'bottom-left',
  BOTTOM_RIGHT: 'bottom-right',
  TOP_LEFT: 'top-left',
  TOP_RIGHT: 'top-right',
} as const;
export type HudPlace = (typeof HudPlace)[keyof typeof HudPlace];

export function isHudPlace(value: string): value is HudPlace {
  return (Object.values(HudPlace) as string[]).includes(value);
}
