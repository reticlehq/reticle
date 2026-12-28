import type { HudUseData, HumanControlKind } from '@reticlehq/core';
import { ReticleStorageKey } from '@/storage-keys.js';

/**
 * Presenter tunables + option surface: pure declarations (interfaces + named constants), no
 * behavior. None cross the browser↔bridge↔agent wire, so they live here, not in @reticlehq/core.
 */

/**
 * Border behavior.
 * - 'session': base border persists connect→disconnect; the busy machine drives only the shimmer.
 * - 'busy': back-compat - the busy machine toggles the base border on/off.
 */
export const BorderMode = { SESSION: 'session', BUSY: 'busy' } as const;
export type BorderMode = (typeof BorderMode)[keyof typeof BorderMode];
export const DEFAULT_BORDER_MODE: BorderMode = BorderMode.SESSION;
export const DATA_BUSY = 'data-busy';
export const BUSY_ON = '1';
export const BUSY_OFF = '0';

export interface PresenterOptions {
  /**
   * What the person turned on in the control panel's Settings. Read at each decision, so a switch
   * counts from the next step. Absent: the old page settings decide.
   */
  view?: () => { pointerTip: boolean; spotlight: boolean; sponsored: boolean };
  /** Parts of Reticle on the page that the pointer tip must not cover (the control panel). */
  avoid?: () => readonly { left: number; top: number; right: number; bottom: number }[];
  paceMs?: number;
  /** Settings' Kill Reticle was confirmed. The SDK disconnects itself from the page. */
  onKill?: () => void;
  /** Injected monotonic clock for the glow state machine (tests drive transitions). */
  now?: () => number;
  /** Quiet window before busy -> fading. Overridable so tests run fast. */
  idleAfterMs?: number;
  /** Fade duration before fading -> idle (keep in sync with the glow CSS opacity transition). */
  glowFadeMs?: number;
  /** Liveness heartbeat interval (ms). Overridable so tests run fast. */
  heartbeatMs?: number;
  /** Quiet (ms) after which the act strip shows the live "idle · {duration}" clock. Test-overridable. */
  idleNoticeMs?: number;
  /** Quiet (ms) after which the session AUTO-ENDS (glow off, panel kept). Default 5min; agent-tunable. */
  idleEndMs?: number;
  /** Session id, surfaced in the exported run state. */
  sessionId?: string;
  /** The project this page reports to, so the HUD's dashboard links open on it. */
  projectId?: string;
  /** Deprecated: accepted for source compat; the live log no longer auto-expires. */
  narrationDwellMs?: number;
  /**
   * 'session' (default): base border persists connect→disconnect, busy machine drives only the
   * shimmer. 'busy': back-compat - busy machine toggles the base border on/off.
   */
  border?: BorderMode;
  /** Max accumulated activity-log rows before the oldest are pruned. Default 50. */
  logMax?: number;
  /** Called when the human clicks pause/resume/end or sends a message from the panel. */
  onControl?: ControlHandler;
  /** A person used the HUD: a control pressed, or where it now sits. Names only; telemetry. */
  onHudUse?: (use: HudUseData) => void;
  /** Overridable ended-border fade delay (native timer). Default 4000. */
  endedFadeMs?: number;
}

export const DEFAULT_PACE = 450;

/**
 * The pace to actually use: the default in a browser a human is watching, zero in an automated one.
 *
 * The HUD paces `beforeAct` so a person can see the cursor reach the element before it fires. In a
 * headless browser that is 450ms of nothing, charged to the agent, on every action. Measured with
 * RETICLE_TRACE across the e2e battery: 42 `act` round-trips, 40 of them in a 452–460ms band -
 * a fixed cost, not app work - 19.7 SECONDS in total, 98.5% of all time the battery spent in the
 * browser, while every other command ran in 1–4ms.
 *
 * `navigator.webdriver` is the discriminator because it is exactly the question being asked: true
 * under automation (Playwright, CDP, the browser pool's leased tabs, CI), false in the dev browser
 * a human has open - the case the HUD exists for, which keeps its pacing untouched.
 *
 * An EXPLICIT `paceMs` always wins: a recorded demo runs under automation and still wants the glide,
 * and an option that quietly ignores what the caller asked for is worse than no option.
 */
export function effectivePaceMs(
  requested: number | undefined,
  nav: Navigator | undefined = 'undefined' === typeof navigator ? undefined : navigator,
): number {
  if (requested !== undefined) {
    return requested;
  }
  return true === nav?.webdriver ? 0 : DEFAULT_PACE;
}

/**
 * Glow state machine phases (exposed via glowPhase for tests). A burst of activity flips the
 * border IN once on the first activity, holds steady (the slow reticle-pulse breathing keeps running
 * uninterrupted - no per-action restart/strobe), then fades OUT once after a quiet window.
 */
export const GlowPhase = {
  IDLE: 'idle',
  BUSY: 'busy',
  FADING: 'fading',
} as const;
export type GlowPhase = (typeof GlowPhase)[keyof typeof GlowPhase];

/** Quiet window before busy -> fading. */
export const IDLE_AFTER_MS = 700;
/** Liveness heartbeat: how often the act strip refreshes its "idle · {duration}" clock. */
export const HEARTBEAT_MS = 1000;
/**
 * After this much quiet, the act strip stops showing the last action and starts a LIVE, ticking
 * "◌ idle · {duration} since last action" - so a watcher can tell a 3s think from a dead agent. A
 * frozen panel otherwise looks identical whether the agent paused or stopped.
 */
export const IDLE_NOTICE_MS = 4000;
/**
 * Act-strip copy (presenter-only UI).
 *
 * "idle" is never said, because it is not what is happening and it reads as a verdict on the agent.
 * A quiet strip means one of two DIFFERENT things and the panel has to tell them apart:
 *
 *   PLANNING  the agent is between actions — thinking, reading source, waiting on a model. The
 *             session is alive and something will happen next.
 *   STOPPED   nothing is coming. The session ended, by the idle window or on purpose.
 *
 * Collapsing those into one word is the failure this strip exists to prevent. Calling both "idle"
 * restates it in wording after the timer has solved it in behaviour.
 */
export const ACT_STRIP = {
  READY: 'Ready',
  /** Quiet, but alive. The duration that follows says how long the agent has been thinking. */
  PLANNING_PREFIX: 'planning next action · ',
  /** Quiet, and nothing is coming. */
  STOPPED: 'stopped',
  STOPPED_PREFIX: 'stopped · ',
  NOW: 'now',
  SINCE_LAST: ' since last action',
  harnessTesting: (steps: number): string =>
    `Testing · Harness · ${String(steps)} step${1 === steps ? '' : 's'}`,
} as const;
/** Default session-idle-end: after this much quiet the session auto-ends (glow off, panel persists
 * for analysis). Agent-tweakable via reticle_session { idleEndMs } for the app's needs. */
export const IDLE_END_MS = 300_000;
/** Floor for a tweaked idle-end so the agent can't set a uselessly tiny window. */
export const IDLE_END_MIN_MS = 5_000;
/** Must match the glow CSS opacity transition.25s) so phase reaches idle after the fade paints. */
export const GLOW_FADE_MS = 250;
export const GLOW_ON = '1';
export const GLOW_OFF = '0';
export const DATA_ON = 'data-on';
/** Corner label inside the viewport glow so the border reads as Reticle's, not the app's. */
export const GLOW_LABEL_ATTR = 'data-reticle-glow-label';
/** The overlay root's state attribute, which the shell styles resolve colour against. */
export const STATE_ATTR = 'data-reticle-state';
/**
 * Not a SessionState: there is no session. It is the absence of one, said out loud.
 *
 * Kept off `SessionState` deliberately — that enum crosses the wire, and this state exists only
 * because nothing crossed the wire.
 */
export const UNREACHABLE_STATE = 'unreachable';

/**
 * Below this viewport width the HUD never opens the panel by itself. The 320 px panel plus its dock
 * is most of a phone screen, and it covered the app's own controls (#2071). The pill stays; a tap
 * on it opens the panel.
 */
export const NARROW_VIEWPORT_PX = 480;

/** Overlay-root attribute toggled when the HUD is collapsed to the FAB. */
export const MIN_ATTR = 'data-reticle-min';
/** Overlay-root attribute toggled when the agent chat panel is open. */
export const CHAT_ATTR = 'data-reticle-chat';
/** Fixed dock wrapper that stacks chat above the morphing HUD shell. */
export const DOCK_ATTR = 'data-reticle-dock';
/** Collapsed circular control that expands the toolbar. */
export const FAB_ATTR = 'data-reticle-fab';
/** Toolbar chat toggle button. */
export const CHAT_TOGGLE_ATTR = 'data-reticle-chat-toggle';
/** Agent chat panel anchored to the dock. */
export const CHAT_PANEL_ATTR = 'data-reticle-chat-panel';
/** Chat panel opens above or below the HUD bar depending on viewport space. */
export const CHAT_PLACEMENT_ATTR = 'data-reticle-chat-placement';
/** Settings card opens above or below the HUD bar depending on viewport space. */
export const SETTINGS_PLACEMENT_ATTR = 'data-reticle-settings-placement';
/** Horizontal alignment of dock-anchored panels (start = left, end = right). */
export const DOCK_ALIGN_ATTR = 'data-reticle-dock-align';
export const Placement = { ABOVE: 'above', BELOW: 'below' } as const;
/** Show/hide annotation markers. */
export const MARKERS_BTN_ATTR = 'data-reticle-markers-btn';
/** Clear every annotation on the page. */
export const CLEAR_MARKS_ATTR = 'data-reticle-clear-marks';
/** Copy every annotation as a prompt to paste into an agent. */
export const COPY_MARKS_ATTR = 'data-reticle-copy-marks';
/** The row holding the annotation count and the copy button; hidden while there are no marks. */
export const MARKS_ROW_ATTR = 'data-reticle-marks-row';
/** Collapsed FAB annotation-count badge. */
export const MARK_COUNT_ATTR = 'data-reticle-mark-count';
/**
 * Turn annotation on and off from the toolbar.
 *
 * Reachable only as a side effect of expanding the HUD, there is no way to keep the HUD open and
 * stop annotating, and nothing on screen says the mode exists. It is a mode the user chooses, so it
 * gets a control they can see and press.
 */
export const ANNOTATE_BTN_ATTR = 'data-reticle-annotate-btn';
/** Minimise the agent chat back to the toolbar, without collapsing the whole HUD. */
export const CHAT_MIN_ATTR = 'data-reticle-chat-min';
/** Overlay flag: is the impact report on screen. */
export const REPORT_ATTR = 'data-reticle-report';
/** The report panel itself. */
export const REPORT_PANEL_ATTR = 'data-reticle-report-panel';
/** The report's close button. */
export const REPORT_CLOSE_ATTR = 'data-reticle-report-close';
/** The toolbar button that opens the report. */
export const REPORT_BTN_ATTR = 'data-reticle-report-btn';

/** The capsule that stands in for the chat while it is minimised - state dot + last action. */
export const CHAT_PILL_ATTR = 'data-reticle-chat-pill';
/** Settings gear is open - the card sits above the dock. */
export const SETTINGS_ATTR = 'data-reticle-settings';
export const SETTINGS_BTN_ATTR = 'data-reticle-settings-btn';
export const SETTINGS_PANEL_ATTR = 'data-reticle-settings-panel';
export const SETTINGS_CLOSE_ATTR = 'data-reticle-settings-close';
export const SETTING_KEY_ATTR = 'data-reticle-setting';
export const SETTINGS_STORAGE_KEY = ReticleStorageKey.PRESENTER_SETTINGS;
/**
 * Per-TAB memory that the HUD was minimised by hand — not a saved preference.
 *
 * `sessionStorage`, so it survives the reload it exists for and nothing longer. Minimising the panel
 * to reach one control underneath it is not a decision about every future session, which is what
 * `autoOpenChat` in the settings profile is for.
 */
export const MINIMISED_STORAGE_KEY = ReticleStorageKey.PRESENTER_MINIMISED;
/**
 * Per-BROWSER memory that the person left the panel open. `localStorage`, because it is their choice
 * about the HUD, not about one tab. Only a person's press writes it; an agent that opened the panel
 * did not choose anything for them.
 */
export const OPEN_STORAGE_KEY = ReticleStorageKey.PRESENTER_OPEN;
/** Accent swatch applied to the dock chrome. */
/** Overlay flag: is the page-edge glow wanted at all (user setting). */
export const AMBIENT_GLOW_ATTR = 'data-reticle-ambient-glow';
/** Overlay mirror of the activity strip's liveness, so CSS can pick the ACTIVE status colour. */
export const LIVENESS_ATTR = 'data-reticle-live';
/** When 1, a transparent blocker captures page pointer events. */
export const BLOCK_ATTR = 'data-reticle-block';
/** When 1, the dock is hidden until the page reloads. */
export const HIDDEN_UNTIL_RESTART_ATTR = 'data-reticle-hidden';
/** When 0, activity-log timestamps are hidden. */
export const LOG_TIMESTAMPS_ATTR = 'data-reticle-log-ts';
/** When 1, the chat panel uses a narrower width. */
/** When 1, HUD motion is reduced for accessibility. */
export const REDUCE_MOTION_ATTR = 'data-reticle-reduce-motion';
/** Docs opened from the settings footer. */
export const MCP_DOCS_URL: string =
  'https://github.com/reticlehq/reticle/blob/main/docs/getting-started.md';
/** HUD has been dragged off the default dock - positioned with explicit left/top. */
export const HUD_DRAGGED_ATTR = 'data-dragged';
/** CSS custom properties written when the HUD is dragged. */
export const HUD_POS_X_VAR = '--reticle-hud-x';
export const HUD_POS_Y_VAR = '--reticle-hud-y';
/** Pointer movement below this threshold is treated as a click, not a drag. */
export const HUD_DRAG_THRESHOLD_PX = 4;
/** Minimum gap between a dragged HUD and the viewport edge. */
export const HUD_DOCK_MARGIN_PX = 8;
/** Interactive nodes inside the drag handle that must not start a drag (not the FAB itself). */
export const HUD_DRAG_IGNORE_SEL: string =
  '[data-reticle-pause], [data-reticle-annotate-btn], [data-reticle-markers-btn], [data-reticle-clear-marks], [data-reticle-copy-marks], [data-reticle-end], [data-reticle-min-btn], [data-reticle-settings-btn], [data-reticle-settings-panel], [data-reticle-report-btn], [data-reticle-report-panel], [data-reticle-chat-panel], [data-reticle-chat-toggle], [data-reticle-workspace-btn], [data-reticle-workspace-menu], [data-reticle-copy], [data-reticle-export], .reticle-toolbar-chrome button, .reticle-toolbar-actions button, input, textarea, select, a, .reticle-head-ctl, [data-reticle-tally], .reticle-maxhint';
export const THROTTLED_ATTR = 'data-reticle-throttled';

/**
 * The toolbar tooltip's layer, INSIDE the HUD's own stacking context.
 *
 * A tooltip is the one element that is always transient and always meant to be read, so it belongs
 * above everything else the HUD draws. It was at 3, below the chat panel (8) and the settings panel
 * (30) — every one of them a sibling — so hovering a menu item with a panel open showed the tooltip
 * behind the panel.
 *
 * Defined HERE rather than beside the other z-index constants: `presenter-styles.ts` imports every
 * style module, so a constant there and a rule in `presenter-shell-styles.ts` form a CYCLE — the
 * template literal evaluates before the import resolves and emits `z-index:undefined`, which
 * browsers drop silently. A leaf module has no such edge.
 *
 * Above the HUD's panels and deliberately NOT above the page: the HUD lives in one stacking context
 * on purpose, and a tooltip that outranked the document would paint over the app being verified.
 * The headroom is for panels that do not exist yet; a test compares this against every panel's
 * declared z-index rather than pinning the number, so a future panel cannot quietly overtake it.
 */
export const Z_HUD_TOOLTIP = 100;

/** Payload the panel hands to its host when the human drives a control. */
export interface ControlIntent {
  kind: HumanControlKind;
  text?: string;
  /** ANSWER: the ask this answers, and the answer (text or chosen labels), or skipped. */
  askId?: string;
  value?: string | string[];
  skipped?: boolean;
  /** HANDBACK: what the person changed while they had the controls. */
  changes?: string[];
}
export type ControlHandler = (intent: ControlIntent) => void;
