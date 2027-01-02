/**
 * The box that a rendered screenshot shows in place of a frame the page cannot read. It is drawn in
 * an SVG image, where the HUD's custom properties do not apply, so these are values. They live here
 * and not beside the HUD tokens because `presenter` already needs `dom`, and `dom` must not need it back.
 */
export const UNDRAWN_FRAME_TOKENS = {
  surface: '#eeeeee',
  border: '#666666',
  text: '#333333',
} as const;
