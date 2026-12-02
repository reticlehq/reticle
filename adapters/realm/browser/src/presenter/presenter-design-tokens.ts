/**
 * Reticle HUD design tokens, adapted from the Reticle platform's design system: near-black surfaces,
 * warm white text, saffron brand accent, a 4px spacing rhythm, and 6/10/14px radii. The HUD keeps
 * a compact type scale and a separate session-state accent because it must fit beside the app and
 * still communicate running/paused/ended at a glance.
 */
export const PRESENTER_DESIGN_TOKENS_CSS: string = `
[data-reticle-overlay]{
  --reticle-hud-space-0:0px;
  --reticle-hud-space-1:4px;
  --reticle-hud-space-2:8px;
  --reticle-hud-space-3:12px;
  --reticle-hud-space-4:16px;
  --reticle-hud-radius-sm:6px;
  --reticle-hud-radius-md:10px;
  --reticle-hud-radius-lg:14px;
  --reticle-hud-radius-pill:9999px;
  --reticle-hud-size-xs:11px;
  --reticle-hud-size-sm:12px;
  --reticle-hud-size-base:13px;
  --reticle-hud-icon-size:18px;
  --reticle-hud-control-size:36px;
  --reticle-hud-control-gap:4px;
  /* Compact: the HUD sits over the user's own app. 400×560 covered too much of it. */
  --reticle-hud-dock-width:320px;
  --reticle-hud-panel-height:440px;
  --reticle-hud-ground:#0b0b0c;
  --reticle-hud-surface:#151417;
  --reticle-hud-inset:#232227;
  --reticle-hud-hover:#1e1d22;
  --reticle-hud-border:#29282d;
  --reticle-hud-border-strong:#3a3941;
  --reticle-hud-text:#f5f3ef;
  --reticle-hud-text-muted:#a6a29a;
  --reticle-hud-text-faint:#8b867d;
  --reticle-hud-brand:#f0872e;
  --reticle-hud-brand-soft:#2a1b0d;
  /* Design system "pass" on the dark ground: proved, done, and the person holding the controls. */
  --reticle-hud-pass:#35d495;
  /* Design system fail, partial and running on the dark ground: a break, not proved or paused, and
     Reticle's own agent driving. Status always also carries a glyph, never colour alone. */
  --reticle-hud-fail:#ff6f5e;
  --reticle-hud-fail-soft:#5a2a24;
  --reticle-hud-partial:#eeb033;
  --reticle-hud-running:#a78bfa;
  /* The one capsule (HUD mock, one size scale): 40 px high, 28 px buttons, 24 px from the edge. */
  --reticle-hud-capsule-height:40px;
  --reticle-hud-capsule-button:28px;
  --reticle-hud-capsule-edge:24px;
  /* Every sheet over the page: 360 px wide, at most half the viewport, 8 px above the capsule. */
  --reticle-hud-sheet-width:360px;
  --reticle-hud-sheet-max-height:50vh;
  --reticle-hud-sheet-gap:8px;
  /* Type: Hanken Grotesk and Geist Mono (design system); a page that does not load them falls back. */
  --reticle-hud-font-sans:'Hanken Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;
  --reticle-hud-font-mono:'Geist Mono','SF Mono',ui-monospace,Menlo,Consolas,monospace;
  /* The display cut (design system display-xl): bold with tight tracking, for a verdict. */
  --reticle-hud-display-weight:700;
  --reticle-hud-display-tracking:-0.03em;
  --reticle-hud-size-verdict:18px;
  --reticle-hud-size-md:14px;
  --reticle-hud-active:#3b82f6;
  --reticle-hud-shadow:0 28px 64px -18px rgba(0,0,0,.72);
  /* Motion: short, and none at all with reduced motion. */
  --reticle-hud-duration-fast:120ms;
  --reticle-hud-duration:200ms;
  /* The pointer: the computer realm's arrow (hud.swift Token.pointer*), the same in a page. */
  --reticle-pointer-fill:#0b0b0c;
  --reticle-pointer-edge-a:#f0872e;
  --reticle-pointer-edge-b:#3b82f6;
  --reticle-pointer-edge-width:2.2;
  --reticle-pointer-ring:rgba(245,243,239,.55);
  --reticle-hud-ease:cubic-bezier(.4,0,.2,1);
}
`;
