/**
 * The control panel's styles. Every colour, size, radius, font and duration is a design token
 * (`presenter-design-tokens.ts`, from the Reticle design system); nothing here is a raw value but
 * layout. Status is never colour alone: each state also has a glyph or words.
 */
import { HUD_ROOT_ATTR } from './hud-root.js';

const R = `[${HUD_ROOT_ATTR}]`;

export const HUD_CSS: string = `
${R}{position:fixed;inset:0;pointer-events:none;z-index:2147483646;font-family:var(--reticle-hud-font-sans);color:var(--reticle-hud-text);-webkit-font-smoothing:antialiased}
${R} *{box-sizing:border-box}
${R} .rh-dock{position:absolute;bottom:var(--reticle-hud-capsule-edge);display:flex;flex-direction:column;align-items:center;gap:var(--reticle-hud-sheet-gap);pointer-events:none}
${R}[data-place="center"] .rh-dock{left:50%;transform:translateX(-50%)}
${R}[data-place="right"] .rh-dock{right:var(--reticle-hud-capsule-edge);align-items:flex-end}
${R}[data-place="bottom-right"] .rh-dock{right:var(--reticle-hud-capsule-edge);align-items:flex-end}
${R}[data-place="bottom-left"] .rh-dock{left:var(--reticle-hud-capsule-edge);align-items:flex-start}
${R}[data-place^="top"] .rh-dock{bottom:auto;top:var(--reticle-hud-capsule-edge);flex-direction:column-reverse}
${R}[data-place="top-left"] .rh-dock{left:var(--reticle-hud-capsule-edge);align-items:flex-start}
${R}[data-place="top-right"] .rh-dock{right:var(--reticle-hud-capsule-edge);align-items:flex-end}
${R} .rh-dock>*{pointer-events:auto}
${R} button{font:inherit;color:inherit;cursor:pointer}
${R} button:focus-visible,${R} input:focus-visible{outline:2px solid var(--reticle-hud-brand);outline-offset:2px}

/* The capsule */
${R} .rh-capsule{display:inline-flex;align-items:center;gap:var(--reticle-hud-space-2);height:var(--reticle-hud-capsule-height);max-width:min(560px,calc(100vw - 32px));padding:0 6px;border-radius:var(--reticle-hud-radius-pill);background:var(--reticle-hud-ground);border:1px solid var(--reticle-hud-border);box-shadow:var(--reticle-hud-shadow);font-size:var(--reticle-hud-size-base);font-weight:500;line-height:1;white-space:nowrap;transition:border-color var(--reticle-hud-duration) var(--reticle-hud-ease)}
${R} .rh-mark{flex:none;display:inline-flex;align-items:center;justify-content:center;width:var(--reticle-hud-capsule-button);height:var(--reticle-hud-capsule-button);border:0;border-radius:50%;background:transparent;color:var(--reticle-hud-text)}
${R} .rh-mark svg{width:17px;height:17px}
${R} .rh-mark:hover{background:var(--reticle-hud-hover)}
${R} .rh-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--reticle-hud-active)}
${R} .rh-glyph{flex:none;font-weight:var(--reticle-hud-display-weight)}
${R} .rh-text{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
${R} .rh-meta{flex:none;font:500 var(--reticle-hud-size-sm)/1 var(--reticle-hud-font-mono);color:var(--reticle-hud-text-muted);font-variant-numeric:tabular-nums}
${R} .rh-place{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--reticle-hud-text-muted);font-size:var(--reticle-hud-size-sm)}
${R} .rh-rec{flex:none;height:20px;padding:0 7px;border-radius:var(--reticle-hud-radius-sm);border:1px solid var(--reticle-hud-fail-soft);font:500 var(--reticle-hud-size-xs)/18px var(--reticle-hud-font-mono);color:var(--reticle-hud-fail)}
${R} .rh-rec::before{content:'● '}
${R} .rh-ib{flex:none;display:inline-flex;align-items:center;justify-content:center;width:var(--reticle-hud-capsule-button);height:var(--reticle-hud-capsule-button);padding:0;border:0;border-radius:50%;background:var(--reticle-hud-hover);color:var(--reticle-hud-text)}
${R} .rh-ib:hover{background:var(--reticle-hud-inset)}
${R} .rh-btn{flex:none;height:var(--reticle-hud-capsule-button);padding:0 var(--reticle-hud-space-3);border-radius:var(--reticle-hud-radius-pill);border:1px solid var(--reticle-hud-border-strong);background:transparent;font-weight:600;font-size:var(--reticle-hud-size-sm);white-space:nowrap}
${R} .rh-btn:hover{background:var(--reticle-hud-hover)}
${R} .rh-btn-primary{background:var(--reticle-hud-text);border-color:var(--reticle-hud-text);color:var(--reticle-hud-ground)}
${R} .rh-btn-primary:hover{background:var(--reticle-hud-text-muted)}
${R} .rh-btn-person{background:var(--reticle-hud-brand);border-color:var(--reticle-hud-brand);color:var(--reticle-hud-ground)}
${R} .rh-btn-danger{color:var(--reticle-hud-fail);border-color:var(--reticle-hud-fail-soft)}
${R} .rh-btn-danger[data-armed="true"]{background:var(--reticle-hud-fail);color:var(--reticle-hud-ground)}
${R} .rh-capsule[data-tone="person"]{border-color:var(--reticle-hud-brand)}
${R} .rh-capsule[data-tone="person"] .rh-dot{background:var(--reticle-hud-brand)}
${R} .rh-capsule[data-tone="person"] .rh-btn-primary{background:var(--reticle-hud-brand);border-color:var(--reticle-hud-brand)}
${R} .rh-capsule[data-tone="reticle"] .rh-dot{background:var(--reticle-hud-running)}
${R} .rh-capsule[data-tone="paused"]{border-color:var(--reticle-hud-partial)}
${R} .rh-capsule[data-tone="paused"] .rh-dot{display:none}
${R} .rh-capsule[data-tone="paused"] .rh-glyph{color:var(--reticle-hud-partial);font-size:var(--reticle-hud-size-sm);letter-spacing:-1px}
${R} .rh-capsule[data-tone="muted"] .rh-dot{background:transparent;border:1.5px solid var(--reticle-hud-text-faint)}
${R} .rh-capsule[data-tone="muted"] .rh-text{color:var(--reticle-hud-text-muted)}
${R} .rh-capsule[data-mode="rest"] .rh-dot{display:none}
${R} .rh-capsule[data-mode="rest"]{padding-right:var(--reticle-hud-space-3)}
${R} .rh-capsule[data-tone="pass"] .rh-dot,${R} .rh-capsule[data-tone="fail"] .rh-dot,${R} .rh-capsule[data-tone="none"] .rh-dot{display:none}
${R} .rh-capsule[data-mode="done"] .rh-glyph,${R} .rh-capsule[data-mode="done"] .rh-text{font-weight:var(--reticle-hud-display-weight);letter-spacing:-.01em}
${R} .rh-capsule[data-tone="pass"] .rh-glyph,${R} .rh-capsule[data-tone="pass"] .rh-text{color:var(--reticle-hud-pass)}
${R} .rh-capsule[data-tone="fail"]{border-color:var(--reticle-hud-fail-soft)}
${R} .rh-capsule[data-tone="fail"] .rh-glyph,${R} .rh-capsule[data-tone="fail"] .rh-text{color:var(--reticle-hud-fail)}
${R} .rh-capsule[data-tone="none"] .rh-glyph,${R} .rh-capsule[data-tone="none"] .rh-text{color:var(--reticle-hud-partial)}
@media (prefers-reduced-motion:no-preference){${R}:not([data-reduce-motion]) .rh-capsule[data-mode="acting"] .rh-dot,${R}:not([data-reduce-motion]) .rh-capsule[data-mode="harness"] .rh-dot{animation:rh-pulse 1.2s ease-in-out infinite}}
@keyframes rh-pulse{0%,100%{opacity:1}50%{opacity:.35}}

/* The panel and the sheet: one surface style */
${R} .rh-panel,${R} .rh-sheet{width:var(--reticle-hud-sheet-width);max-width:calc(100vw - 32px);max-height:var(--reticle-hud-sheet-max-height);display:flex;flex-direction:column;border-radius:var(--reticle-hud-radius-lg);background:var(--reticle-hud-ground);border:1px solid var(--reticle-hud-border);box-shadow:var(--reticle-hud-shadow);font-size:var(--reticle-hud-size-base);line-height:1.5;overflow:hidden}
@media (prefers-reduced-motion:no-preference){${R}:not([data-reduce-motion]) .rh-panel,${R}:not([data-reduce-motion]) .rh-sheet{animation:rh-in var(--reticle-hud-duration) var(--reticle-hud-ease)}}
@keyframes rh-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
${R} .rh-sheet{padding:var(--reticle-hud-space-4);gap:var(--reticle-hud-space-3)}
${R} .rh-tabs{flex:none;display:flex;align-items:center;gap:2px;padding:6px;border-bottom:1px solid var(--reticle-hud-border)}
${R} .rh-tab{height:var(--reticle-hud-capsule-button);padding:0 10px;border:0;border-radius:var(--reticle-hud-radius-pill);background:transparent;font-weight:600;font-size:var(--reticle-hud-size-sm);color:var(--reticle-hud-text-muted)}
${R} .rh-tab:hover{color:var(--reticle-hud-text)}
${R} .rh-tab[aria-selected="true"]{background:var(--reticle-hud-hover);color:var(--reticle-hud-text)}
${R} .rh-gear{margin-left:auto;background:transparent;color:var(--reticle-hud-text-muted)}
${R} .rh-gear[aria-selected="true"]{background:var(--reticle-hud-hover);color:var(--reticle-hud-text)}
${R} .rh-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:var(--reticle-hud-space-3);padding:var(--reticle-hud-space-3) 14px 14px}
${R} .rh-note{position:sticky;bottom:0;background:var(--reticle-hud-ground);z-index:1}
${R} .rh-row{display:flex;align-items:center;gap:var(--reticle-hud-space-2)}
${R} .rh-between{justify-content:space-between}
${R} .rh-end{justify-content:flex-end}
${R} .rh-push{margin-left:auto}
${R} .rh-lbl{font:500 var(--reticle-hud-size-xs) var(--reticle-hud-font-mono);letter-spacing:.1em;text-transform:uppercase;color:var(--reticle-hud-text-faint)}
${R} .rh-lbl-person{color:var(--reticle-hud-brand)}
${R} .rh-sub{color:var(--reticle-hud-text-muted);font-size:var(--reticle-hud-size-sm);margin:0}
${R} .rh-hint{margin-top:calc(var(--reticle-hud-space-1) * -1)}
${R} .rh-empty{margin:var(--reticle-hud-space-2) 0;color:var(--reticle-hud-text-muted)}
${R} .rh-title{font-size:15px}
${R} .rh-lead{color:var(--reticle-hud-text-muted)}
${R} .rh-g{flex:none;width:14px;text-align:center;color:var(--reticle-hud-text-faint)}
${R} .rh-g-pass{color:var(--reticle-hud-pass)}
${R} .rh-g-fail{color:var(--reticle-hud-fail)}
${R} .rh-g-none{color:var(--reticle-hud-partial)}
${R} .rh-g-now{color:var(--reticle-hud-active)}
${R} .rh-steps,${R} .rh-activity,${R} .rh-welcome,${R} .rh-outbox{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
${R} .rh-step{display:flex;gap:var(--reticle-hud-space-2);align-items:baseline}
${R} .rh-step-now{font-weight:600}
${R} .rh-step-todo{color:var(--reticle-hud-text-faint)}
${R} .rh-why{margin:0;padding-left:22px;color:var(--reticle-hud-text-muted);font-size:var(--reticle-hud-size-sm)}
${R} .rh-outbox li{padding-left:22px;font-size:var(--reticle-hud-size-sm)}
${R} .rh-box{display:flex;gap:var(--reticle-hud-space-2);align-items:center;padding:4px 4px 4px var(--reticle-hud-space-3);border-radius:var(--reticle-hud-radius-md);background:var(--reticle-hud-surface);border:1px solid var(--reticle-hud-border)}
${R} .rh-input{flex:1;min-width:0;height:var(--reticle-hud-capsule-button);border:0;background:transparent;color:var(--reticle-hud-text);font:inherit;outline:none}
${R} .rh-input::placeholder{color:var(--reticle-hud-text-faint)}
${R} .rh-ask{display:flex;flex-direction:column;gap:var(--reticle-hud-space-2);padding:var(--reticle-hud-space-3);border-radius:var(--reticle-hud-radius-md);background:var(--reticle-hud-surface);border:1px solid var(--reticle-hud-brand)}
${R} .rh-q{margin:0;font-size:15px;font-weight:600;line-height:1.4}
${R} .rh-option{display:flex;align-items:center;gap:var(--reticle-hud-space-2);height:36px;padding:0 var(--reticle-hud-space-3);border-radius:var(--reticle-hud-radius-md);border:1px solid var(--reticle-hud-border);background:var(--reticle-hud-ground);text-align:left}
${R} .rh-option:hover{border-color:var(--reticle-hud-brand)}
${R} .rh-option[aria-pressed="true"]{border-color:var(--reticle-hud-brand);background:var(--reticle-hud-brand-soft)}
${R} .rh-btn:disabled{opacity:.45;cursor:default}
${R} .rh-key{margin-left:auto;font:500 var(--reticle-hud-size-xs) var(--reticle-hud-font-mono);color:var(--reticle-hud-text-faint);border:1px solid var(--reticle-hud-border-strong);border-radius:5px;padding:1px 6px}
${R} .rh-link{margin-left:auto;border:0;background:transparent;color:var(--reticle-hud-text-muted);font-size:var(--reticle-hud-size-sm);text-decoration:underline}
${R} .rh-share{gap:var(--reticle-hud-space-3)}
${R} .rh-share .rh-link{margin-left:0}
${R} .rh-share .rh-lbl{margin-right:auto}
${R} .rh-agent{gap:var(--reticle-hud-space-2);padding:var(--reticle-hud-space-2) 0}
${R} .rh-dot-on{width:7px;height:7px;border-radius:50%;background:var(--reticle-hud-pass)}
${R} .rh-set .rh-dashboard,${R} .rh-set .rh-link{margin-left:var(--reticle-hud-space-2)}
${R} .rh-activity{gap:0}
${R} .rh-ev{display:grid;grid-template-columns:38px 16px 1fr;gap:var(--reticle-hud-space-2);align-items:start;padding:6px 0}
${R} .rh-ev-fail{background:var(--reticle-hud-surface);border-radius:var(--reticle-hud-radius-sm)}
${R} .rh-t{font:500 var(--reticle-hud-size-xs)/20px var(--reticle-hud-font-mono);color:var(--reticle-hud-text-faint);font-variant-numeric:tabular-nums}
${R} .rh-ev-body{display:flex;flex-direction:column;gap:4px;min-width:0}
${R} .rh-ev-note{margin:0;color:var(--reticle-hud-text-muted);font-size:var(--reticle-hud-size-sm);line-height:1.4}
${R} .rh-chips{display:flex;flex-wrap:wrap;gap:4px}
${R} .rh-chip{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:var(--reticle-hud-radius-sm);background:var(--reticle-hud-surface);border:1px solid var(--reticle-hud-border);font:500 var(--reticle-hud-size-xs) var(--reticle-hud-font-mono);color:var(--reticle-hud-text-muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
${R} .rh-chip-fail{color:var(--reticle-hud-fail);border-color:var(--reticle-hud-fail-soft)}
${R} .rh-chip-place{color:var(--reticle-hud-text-faint)}
${R} .rh-result{display:flex;flex-direction:column;gap:var(--reticle-hud-space-2);padding:var(--reticle-hud-space-3);border-radius:var(--reticle-hud-radius-md);background:var(--reticle-hud-surface);border:1px solid var(--reticle-hud-border)}
${R} .rh-result[data-tone="fail"]{border-color:var(--reticle-hud-fail-soft)}
${R} .rh-verdict{font-size:var(--reticle-hud-size-verdict);font-weight:var(--reticle-hud-display-weight);letter-spacing:var(--reticle-hud-display-tracking)}
${R} .rh-result[data-tone="pass"] .rh-verdict{color:var(--reticle-hud-pass)}
${R} .rh-result[data-tone="fail"] .rh-verdict{color:var(--reticle-hud-fail)}
${R} .rh-result[data-tone="none"] .rh-verdict{color:var(--reticle-hud-partial)}
${R} .rh-broken{display:flex;flex-direction:column;gap:4px}
${R} .rh-src{margin:0;font-size:var(--reticle-hud-size-sm);color:var(--reticle-hud-text-muted)}
${R} .rh-src code{font-family:var(--reticle-hud-font-mono);color:var(--reticle-hud-fail)}
${R} .rh-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--reticle-hud-space-2)}
${R} .rh-stat{display:flex;flex-direction:column}
${R} .rh-num{font-size:22px;font-weight:var(--reticle-hud-display-weight);letter-spacing:var(--reticle-hud-display-tracking);font-variant-numeric:tabular-nums}
${R} .rh-num-fail{color:var(--reticle-hud-fail)}
${R} .rh-set{display:flex;align-items:center;justify-content:space-between;gap:var(--reticle-hud-space-3);min-height:44px;border-bottom:1px solid var(--reticle-hud-hover)}
${R} .rh-set:last-child{border-bottom:0}
${R} .rh-set-l{display:block}
${R} .rh-set-d{display:block;font-size:var(--reticle-hud-size-xs);color:var(--reticle-hud-text-faint);line-height:1.35}
${R} .rh-sw{flex:none;position:relative;width:28px;height:16px;padding:0;border:0;border-radius:8px;background:var(--reticle-hud-border-strong)}
${R} .rh-sw::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--reticle-hud-text);transition:left var(--reticle-hud-duration-fast) var(--reticle-hud-ease)}
${R} .rh-sw[aria-checked="true"]{background:var(--reticle-hud-pass)}
${R} .rh-sw[aria-checked="true"]::after{left:14px}
${R} .rh-chart{display:flex;align-items:flex-end;gap:4px;height:56px}
${R} .rh-day{flex:1;display:flex;flex-direction:column;justify-content:flex-end;gap:2px;height:100%}
${R} .rh-bar{display:block;min-height:2px;border-radius:2px;background:var(--reticle-hud-pass);max-height:70%}
${R} .rh-bar-fail{background:var(--reticle-hud-fail);max-height:28%}
${R} .rh-flow-name{font:500 var(--reticle-hud-size-sm) var(--reticle-hud-font-mono);color:var(--reticle-hud-text)}
${R} .rh-btn-reticle{border-color:var(--reticle-hud-running);color:var(--reticle-hud-running)}
${R} .rh-sw:disabled{opacity:.45;cursor:default}
${R} .rh-welcome li{display:flex;gap:var(--reticle-hud-space-2);align-items:center}
`;
