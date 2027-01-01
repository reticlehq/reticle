/**
 * What a person did with the in-page HUD, as names only.
 *
 * The HUD is where a human meets Reticle, and nothing measured it: which controls get used, which
 * panel is open, whether the HUD spends its life as a bubble or open, which settings get changed.
 * Every id is the name of a control Reticle rendered, never text from the page, a flow name or a
 * URL: the telemetry contract's "names, never values". A control whose id is not listed here is
 * dropped at the daemon rather than counted, so a new control cannot leak free text by accident;
 * the browser test that walks the rendered HUD fails if any control has no id in this list.
 */

/** Controls whose id is the attribute name alone (`data-reticle-pause` -> `pause`). */
const PLAIN_CONTROLS = [
  'fab',
  'pause',
  'chat-toggle',
  'markers-btn',
  'end',
  'done',
  'clear-marks',
  'copy-marks',
  'copy',
  'export',
  'annotate-btn',
  'report-btn',
  'settings-btn',
  'min-btn',
  'chat-min',
  'chat-pill',
  'chat-impact',
  'copy-all-notes',
  'promo-link',
  'replay',
  'carousel-dot',
  'carousel-prev',
  'carousel-next',
  'carousel-close',
  'page-close',
  'team-open',
  'team-save',
  'talk-book',
  'account-signin',
  'account-trigger',
  'account-signout',
  'account-dashboard',
  'sync-now',
  'report-scope',
  'report-close',
  'share-x',
  'share-in',
  'share-copy',
  'refer',
  'settings-close',
  'settings-help',
  'settings-reset',
  'settings-mcp',
  'settings-kill',
  'feedback-email',
  'feedback-call',
  'workspace-btn',
  'workspace-copy',
  'mark-cancel',
  'mark-send',
  // The Agent Log's own Harness switch; the Settings one is `setting.harnessEnabled`.
  'harness-switch',
  // Run Harness beside it, and Stop while the drive it started runs.
  'harness-run',
  'harness-stop',
  // The Agent Log's foot row: opens the Harness page.
  'harness-open',
  // The Agent Log's foot row: the Harness on/off switch.
  'harness-toggle',
  // Link this project, on the Harness page.
  'harness-link',
  // The coding-agent block on the Agent Log: copy a prompt when none is connected.
  'agent-copy',
  // "See all" below Impact's recent bugs.
  'defects-all',
  // "See the logs" beside a replay the person started from a chip.
  // The Harness plan board on the Agent Log: hide it, or open one journey's steps.
  'plan-close',
  'plan-journey',
] as const;

/** The attributes whose value is part of the id. Read by the browser to build one. */
export const HUD_KEYED_ATTRS = [
  'setting',
  'check',
  'settings-cycle',
  'theme',
  'tour-target',
  'link',
  'annotation-tab',
  'chat-view-btn',
  'runbar-btn',
  'ask-btn',
  'takeover-btn',
  'spotlight-btn',
  'panel',
  'panel-tab',
  'panel-setting',
] as const;

/** Controls whose id also carries a key Reticle authored (`data-reticle-setting="x"` -> `setting.x`). */
const KEYED_CONTROLS = {
  setting: [
    'autoOpenChat',
    'showTimestamps',
    'showTally',
    'showSpotlight',
    'showSponsored',
    'reactComponents',
    'hideUntilRestart',
    'harnessEnabled',
    'reduceMotion',
    'ambientGlow',
  ],
  check: ['blockPageInteractions', 'clearOnCopy'],
  'settings-cycle': ['outputDetail'],
  theme: ['signal', 'traffic', 'mono', 'neon', 'ember'],
  'tour-target': ['copy', 'back', 'done', 'next', 'skip'],
  link: ['docs', 'github', 'site', 'discord', 'defect', 'dashboard'],
  'annotation-tab': ['current', 'history'],
  'chat-view-btn': ['activity', 'flows', 'annotations', 'harness'],
  // The run bar (the dock during a run).
  'runbar-btn': ['open', 'cta', 'pause', 'resume', 'end'],
  // The agent's ask card. An option is counted as `option`, never by its words.
  'ask-btn': ['skip', 'send', 'fill', 'done', 'deny', 'allow', 'option'],
  'takeover-btn': ['keep', 'pause', 'resume'],
  'spotlight-btn': ['open', 'close'],
  // The control panel of 4.0 (page and computer): its capsule and panel controls, named by
  // `data-hud-act`. A tab and a setting switch carry their key. The browser's
  // hud-panel-telemetry test fails on a control of the panel that is not in these lists.
  panel: [
    'panel',
    'pause',
    'resume',
    'end',
    'stop-harness',
    'answer',
    'hand-back',
    'result',
    'notes-done',
    'fix',
    'send-note',
    'answer-option',
    'answer-multi',
    'answer-text',
    'answer-secret',
    'secret-typed',
    'allow',
    'skip',
    'stop-reticle',
    'welcomed',
    'replay',
    'sign-in',
    'harness-toggle',
    'harness-run',
    'turn-done',
    'copy-log',
    'copy-prompt',
    'copy-signout',
    'notes-start',
    'hide',
  ],
  'panel-tab': ['now', 'activity', 'impact', 'memory', 'settings'],
  'panel-setting': ['pointerTip', 'spotlight', 'sponsored', 'reduceMotion'],
} as const satisfies Record<(typeof HUD_KEYED_ATTRS)[number], readonly string[]>;

let controls: ReadonlySet<string> | undefined;

/**
 * Is this a control id the HUD renders?
 *
 * The set is built on first use rather than at module scope: core's root entry is on every page
 * load, and a Set constructed at the top of a module is a side effect no bundler can drop.
 */
export function isHudControl(id: string): boolean {
  controls ??= new Set<string>([
    ...PLAIN_CONTROLS,
    ...Object.entries(KEYED_CONTROLS).flatMap(([attr, keys]) =>
      (keys as readonly string[]).map((k) => `${attr}.${k}`),
    ),
  ]);
  return controls.has(id);
}
