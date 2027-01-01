import type { HarnessConfig } from '@reticlehq/core';
import {
  SETTINGS_ATTR,
  SETTINGS_BTN_ATTR,
  SETTINGS_PANEL_ATTR,
  SETTINGS_CLOSE_ATTR,
  SETTING_KEY_ATTR,
  SETTINGS_STORAGE_KEY,
  AMBIENT_GLOW_ATTR,
  BLOCK_ATTR,
  HIDDEN_UNTIL_RESTART_ATTR,
  LOG_TIMESTAMPS_ATTR,
  REDUCE_MOTION_ATTR,
  DOCK_ATTR,
  MCP_DOCS_URL,
} from './presenter-config.js';
import {
  PresenterIcon,
  PRESENTER_ICON_SIZE,
  setHiIcon,
  hiIconHtml,
} from './icons/presenter-icons.js';
import { HUD_SURFACE_CLASS } from './chrome/presenter-hud-chrome.js';
import { resetHudDockPosition } from './presenter-drag.js';
import { findDock, scheduleSyncDockLayout } from './presenter-dock-layout.js';
import { SETTINGS_CSS } from './presenter-settings-styles.js';
import { creditsLeftText, creditsSpent, creditsUsedText, type Credits } from '@reticlehq/core/hud';
import type { AccountState } from '@reticlehq/core';
import { DISCOVERY_CALL_URL, FOUNDER_EMAIL, FOUNDER_MAILTO } from '@reticlehq/core/page';
import {
  ACCOUNT_TEXT,
  accountControlHtml,
  paintAccountSlot,
  type AccountDetails,
} from '@/presenter/presenter-account.js';

export { SETTINGS_CSS };

/** How much detail lands in copied/exported run state. */
export const OutputDetail = {
  MINIMAL: 'minimal',
  STANDARD: 'standard',
  VERBOSE: 'verbose',
} as const;
export type OutputDetail = (typeof OutputDetail)[keyof typeof OutputDetail];

/**
 * Status themes: ONE choice, three colours.
 *
 * This was four separate pickers - a chrome accent plus a swatch row per state - which is 28
 * decisions to land on a set that works together. A theme is a combination we have already checked
 * reads as a progression (working -> waiting -> done) and against a dark app, so the choice is
 * "which mood", not "which four hex values".
 */
const StatusThemeId = {
  SIGNAL: 'signal',
  TRAFFIC: 'traffic',
  MONO: 'mono',
  NEON: 'neon',
  EMBER: 'ember',
} as const;
type StatusThemeId = (typeof StatusThemeId)[keyof typeof StatusThemeId];

interface StatusTheme {
  id: StatusThemeId;
  label: string;
  active: string;
  idle: string;
  ended: string;
}

const STATUS_THEMES: readonly StatusTheme[] = [
  {
    id: StatusThemeId.SIGNAL,
    label: 'Signal',
    active: '#3b82f6',
    idle: '#eab308',
    ended: '#ef4444',
  },
  {
    id: StatusThemeId.TRAFFIC,
    label: 'Traffic',
    active: '#22c55e',
    idle: '#eab308',
    ended: '#ef4444',
  },
  { id: StatusThemeId.MONO, label: 'Mono', active: '#fafafa', idle: '#a3a3a3', ended: '#525252' },
  { id: StatusThemeId.NEON, label: 'Neon', active: '#06b6d4', idle: '#a855f7', ended: '#f43f5e' },
  { id: StatusThemeId.EMBER, label: 'Ember', active: '#f97316', idle: '#facc15', ended: '#7f1d1d' },
];

const FALLBACK_THEME: StatusTheme = {
  id: StatusThemeId.SIGNAL,
  label: 'Signal',
  active: '#3b82f6',
  idle: '#eab308',
  ended: '#ef4444',
};

export function statusTheme(id: StatusThemeId): StatusTheme {
  return STATUS_THEMES.find((t) => t.id === id) ?? FALLBACK_THEME;
}

export interface PresenterSettings {
  outputDetail: OutputDetail;
  /**
   * The colours the HUD signals session state with - the dot, the panel wash, the page glow, the
   * FAB halo and the annotation marks all read from whichever one is current. One choice, because
   * the three have to work as a set and against the user's own app.
   */
  statusThemeId: StatusThemeId;
  /** The page-edge glow. Off leaves every other signal (dot, panel, FAB) in place. */
  ambientGlow: boolean;
  reactComponents: boolean;
  hideUntilRestart: boolean;
  clearOnCopy: boolean;
  blockPageInteractions: boolean;
  showTally: boolean;
  showTimestamps: boolean;
  autoOpenChat: boolean;
  reduceMotion: boolean;
  /** One line from Reticle under the pointer (Spotlight). Off hides Reticle's own and sponsored lines. */
  showSpotlight: boolean;
  /** Sponsored Spotlight lines a platform pushes. Opt-in: off until the person turns it on. */
  showSponsored: boolean;
}

const OUTPUT_DETAIL_OPTIONS: { value: OutputDetail; label: string }[] = [
  { value: OutputDetail.MINIMAL, label: 'Minimal' },
  { value: OutputDetail.STANDARD, label: 'Standard' },
  { value: OutputDetail.VERBOSE, label: 'Verbose' },
];

const DEFAULT_SETTINGS: PresenterSettings = {
  outputDetail: OutputDetail.STANDARD,
  statusThemeId: StatusThemeId.SIGNAL,
  ambientGlow: true,
  reactComponents: false,
  hideUntilRestart: false,
  clearOnCopy: false,
  blockPageInteractions: true,
  showTally: false,
  showTimestamps: true,
  // OFF by default since 4.0. Off used to mean a bare toolbar; now the pointer tip names every step
  // beside the agent's pointer and an ask arrives as a card there, so the panel no longer has to
  // cover the app for the person to follow the run (design system: the panel opens only from the
  // logo). A user who wants it to open turns this on and it stays on: a stored value is honoured
  // over the default, pinned in presenter-chat-default.test.ts.
  autoOpenChat: false,
  reduceMotion: false,
  showSpotlight: true,
  showSponsored: false,
};

let activeSettings: PresenterSettings = loadPresenterSettings();

export function getPresenterSettings(): PresenterSettings {
  return activeSettings;
}

export function loadPresenterSettings(): PresenterSettings {
  if ('undefined' === typeof localStorage) return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (null === raw) return { ...DEFAULT_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if ('object' !== typeof parsed || null === parsed) return { ...DEFAULT_SETTINGS };
    const o = parsed as Record<string, unknown>;
    return {
      outputDetail: isOutputDetail(o['outputDetail'])
        ? o['outputDetail']
        : DEFAULT_SETTINGS.outputDetail,
      reactComponents: true === o['reactComponents'],
      // NOT read back from storage. "Until restart" has to mean until restart: persisted, it
      // survived the reload that was supposed to undo it, and the only way back was clearing
      // localStorage by hand - the HUD was simply gone, including the settings panel that turned
      // it off. It is a this-page-only switch, so it lives only in memory.
      hideUntilRestart: false,
      statusThemeId: isStatusThemeId(o['statusThemeId'])
        ? o['statusThemeId']
        : DEFAULT_SETTINGS.statusThemeId,
      ambientGlow:
        'boolean' === typeof o['ambientGlow'] ? o['ambientGlow'] : DEFAULT_SETTINGS.ambientGlow,
      clearOnCopy: true === o['clearOnCopy'],
      blockPageInteractions:
        'boolean' === typeof o['blockPageInteractions']
          ? o['blockPageInteractions']
          : DEFAULT_SETTINGS.blockPageInteractions,
      showTally: 'boolean' === typeof o['showTally'] ? o['showTally'] : DEFAULT_SETTINGS.showTally,
      showTimestamps:
        'boolean' === typeof o['showTimestamps']
          ? o['showTimestamps']
          : DEFAULT_SETTINGS.showTimestamps,
      autoOpenChat:
        'boolean' === typeof o['autoOpenChat'] ? o['autoOpenChat'] : DEFAULT_SETTINGS.autoOpenChat,
      reduceMotion:
        'boolean' === typeof o['reduceMotion'] ? o['reduceMotion'] : DEFAULT_SETTINGS.reduceMotion,
      showSpotlight:
        'boolean' === typeof o['showSpotlight']
          ? o['showSpotlight']
          : DEFAULT_SETTINGS.showSpotlight,
      showSponsored:
        'boolean' === typeof o['showSponsored']
          ? o['showSponsored']
          : DEFAULT_SETTINGS.showSponsored,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function isOutputDetail(v: unknown): v is OutputDetail {
  return v === OutputDetail.MINIMAL || v === OutputDetail.STANDARD || v === OutputDetail.VERBOSE;
}

function isStatusThemeId(v: unknown): v is StatusThemeId {
  return STATUS_THEMES.some((t) => t.id === v);
}

function persistSettings(next: PresenterSettings): void {
  activeSettings = next;
  if ('undefined' === typeof localStorage) return;
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* quota / private mode - settings still apply for this page */
  }
}

function patchSettings(patch: Partial<PresenterSettings>): PresenterSettings {
  const next = { ...activeSettings, ...patch };
  persistSettings(next);
  return next;
}

function settingsHelpIcon(): string {
  return hiIconHtml(PresenterIcon.HELP, PRESENTER_ICON_SIZE.HELP);
}

/** Each option's name and the one line under it that says what it does. */
const SETTING_TEXT = {
  outputDetail: ['Output detail', 'How much a copied run includes.'],
  autoOpenChat: [
    'Open the log automatically',
    'Opens this panel when an agent starts to act in this tab.',
  ],
  showTimestamps: ['Show timestamps', 'Shows how long ago each log row happened.'],
  showTally: ['Show pass/fail count', 'A score pill for this session in the toolbar.'],
  showSpotlight: ['Spotlight', 'One line from Reticle under the pointer. Three a day at most.'],
  showSponsored: ['Sponsored lines', 'Lets Spotlight show a sponsored line. Off by default.'],
  reactComponents: ['React component names', 'Adds component names to copied runs.'],
  blockPageInteractions: [
    'Block page while adding notes',
    'Clicks pin a note instead of using the app.',
  ],
  clearOnCopy: ['Clear notes after copying', 'Starts fresh once your notes are copied.'],
  hideUntilRestart: ['Hide until reload', 'Hides the HUD until this page reloads.'],
  harnessEnabled: ['Allow Reticle to drive', 'Off by default. Lets Run Harness test this project.'],
  reduceMotion: ['Reduce motion', 'Fewer HUD animations.'],
  ambientGlow: ['Page glow', 'Tints the page edges while a session runs.'],
  workspace: ['Workspace', 'The Reticle account this machine is signed in to.'],
} as const;

function settingsLabel(text: string, helpTitle: string, desc = ''): string {
  const help = settingsHelpIcon();
  const line = '' === desc ? '' : `<span class="reticle-settings-desc">${desc}</span>`;
  return `<span class="reticle-settings-labelcol"><span class="reticle-settings-label">${text}<button type="button" class="reticle-settings-help" data-reticle-settings-help title="${helpTitle}" aria-label="${helpTitle}">${help}</button></span>${line}</span>`;
}

function settingsToggleRow(key: keyof typeof SETTING_TEXT, helpTitle: string, extra = ''): string {
  const [label, desc] = SETTING_TEXT[key];
  return `<div class="reticle-settings-row" ${extra}>
    ${settingsLabel(label, helpTitle, desc)}
    <button type="button" class="reticle-settings-toggle" ${SETTING_KEY_ATTR}="${key}" role="switch" aria-checked="false" aria-label="${label}"></button>
  </div>`;
}

function settingsCheckRow(key: keyof typeof SETTING_TEXT, checked: boolean): string {
  const [label, desc] = SETTING_TEXT[key];
  const on = checked ? 'true' : 'false';
  return `<label class="reticle-settings-checkrow" data-reticle-check-row="${key}">
    <span class="reticle-settings-check" data-reticle-check="${key}" role="checkbox" aria-checked="${on}" aria-label="${label}" tabindex="0"></span>
    <span class="reticle-settings-labelcol"><span class="reticle-settings-check-label">${label}</span><span class="reticle-settings-desc">${desc}</span></span>
  </label>`;
}

/** Settings panel markup - anchored above the gear in the toolbar. */
/** Where the account state lands. Filled from a snapshot, like the workspace capsule. */
export const SETTINGS_ACCOUNT_ATTR = 'data-reticle-settings-account';
const SETTINGS_ACCOUNT_ROW_ATTR = 'data-reticle-settings-account-row';
/** The help sentence a (?) click shows under its row. */
const HELP_TEXT_ATTR = 'data-reticle-settings-helptext';
/** The harness row, hidden until the platform has actually said something about it. */
const SETTINGS_HARNESS_ROW_ATTR = 'data-reticle-settings-harness-row';
const HARNESS_HELP =
  'Let Reticle test this app by itself to find defects, from Run Harness or from your coding agent. Off blocks every run. Set here or in your dashboard — both write to the same place.';
/** Shown instead of the switch when the platform says this workspace cannot drive right now. */
export const HARNESS_LOCKED_HELP =
  'The Harness is not available to this workspace right now: see Plan in your Reticle dashboard.';

/** "8 of 10 free credits", from the platform's numbers by grant, or nothing for an unbounded plan. */
export function creditsLeft(credits: Credits | undefined): string {
  if (credits === undefined) return '';
  return creditsSpent(credits) ? creditsUsedText(credits).said : creditsLeftText(credits);
}
/** Sign-in is a device flow the HUD opens in the browser; the terminal is only the fallback. */
const ACCOUNT_HELP = `Whether this machine is signed in to a Reticle workspace. Press ${ACCOUNT_TEXT.SIGNED_OUT} to sign in through your browser.`;

/**
 * Show the harness switch, or hide the row entirely.
 *
 * Three states, and the difference between the last two is the whole reason `harnessConfig` carries
 * two booleans:
 *
 *   - NOT HEARD (`undefined`): no row. An offline machine, an unlinked project or an older platform
 *     cannot honour a switch, and offering one that does nothing is worse than offering none.
 *   - heard, NOT entitled: the row is shown but the switch is disabled, and the help says why. The
 *     person has not turned anything off — their period lapsed or they never had one — and telling
 *     them otherwise is the lie this split exists to prevent.
 *   - heard and entitled: a live switch reflecting what the PLATFORM says, not what this panel
 *     remembers. The dashboard writes the same row; whichever surface you used last, both read this.
 */
export function paintHarnessRow(root: ParentNode, config: HarnessConfig | undefined): void {
  const row = root.querySelector(`[${SETTINGS_HARNESS_ROW_ATTR}]`);
  if (!(row instanceof HTMLElement)) return;
  if (config === undefined) {
    row.hidden = true;
    return;
  }
  row.hidden = false;
  const toggle = row.querySelector(`[${SETTING_KEY_ATTR}="harnessEnabled"]`);
  if (!(toggle instanceof HTMLElement)) return;
  const usable = config.harnessEntitled;
  toggle.setAttribute('aria-checked', config.harnessEnabled && usable ? 'true' : 'false');
  toggle.setAttribute('aria-disabled', usable ? 'false' : 'true');
  const help = row.querySelector('[data-reticle-settings-help]');
  const credits = creditsLeft(config.credits);
  if (help instanceof HTMLElement)
    help.title = usable
      ? [HARNESS_HELP, credits].filter((t) => 0 < t.length).join(' ')
      : creditsSpent(config.credits)
        ? credits
        : HARNESS_LOCKED_HELP;
}

/**
 * Fill the settings panel's account row, or hide it.
 *
 * `offerSignIn` is TRUE here, unlike the report panel. The rule is not chrome-versus-panel — it is
 * whether account state is the SUBJECT of the surface or an interruption on it. Somebody reading a
 * verdict did not ask about their account, and the report panel's own tests call a second sign-in
 * mention there a nag. Somebody who opened Settings is asking exactly this question.
 *
 * Hidden entirely when the daemon sent no account state: absent means UNKNOWN, and a row reading
 * "not signed in" to somebody who is would be the same wrong guess everywhere else avoids.
 */
export function paintSettingsAccount(
  root: HTMLElement,
  account: AccountState | undefined,
  dashboardUrl: string | undefined,
  details: AccountDetails = {},
): void {
  const row = root.querySelector(`[${SETTINGS_ACCOUNT_ROW_ATTR}]`);
  const slot = root.querySelector(`[${SETTINGS_ACCOUNT_ATTR}]`);
  if (!(row instanceof HTMLElement) || !(slot instanceof HTMLElement)) return;
  // `offerSignIn` is true here: somebody who opened Settings is asking exactly this question.
  const html = accountControlHtml(account, { ...details, dashboardUrl }, true);
  row.hidden = 0 === html.length;
  paintAccountSlot(slot, html);
}

/** The two ways to reach the founder from Settings: both go straight to a person. */
const FEEDBACK_TEXT = {
  EMAIL: 'Email the founder',
  EMAIL_TITLE: `Write to ${FOUNDER_EMAIL}: a problem, a wish, anything`,
  CALL: 'Book a call',
  CALL_TITLE: 'Pick a time to talk it through',
} as const;

/** The last row in Settings. One click arms it, a second one disconnects the SDK from this page. */
const KILL_ATTR = 'data-reticle-settings-kill';
const KILL_TEXT = {
  LABEL: 'Kill Reticle',
  ARMED: 'Click again to kill Reticle',
  WARNING:
    'Disconnects Reticle from this page: no HUD, no agent, nothing recorded. To bring it back, restart your dev server or reload the page.',
} as const;

const SDK_VERSION_ATTR = 'data-reticle-sdk-version';
const SDK_VERSION_TEXT = {
  UNKNOWN: 'Reticle SDK version unknown',
  KNOWN: (version: string): string => `Reticle SDK ${version}`,
} as const;

/**
 * Name the SDK this page actually loaded. A dev server can keep serving an old pre-bundled copy after
 * an upgrade, so the CLI's version says nothing about the page's; this line is the page's own answer.
 * Painted by the SDK instance after mount, because the version arrives as a connect option.
 */
export function paintSdkVersion(root: ParentNode, version: string | undefined): void {
  const line = root.querySelector(`[${SDK_VERSION_ATTR}]`);
  if (line !== null)
    line.textContent =
      version === undefined ? SDK_VERSION_TEXT.UNKNOWN : SDK_VERSION_TEXT.KNOWN(version);
}

export function settingsPanelHtml(): string {
  const close = hiIconHtml(PresenterIcon.REMOVE, PRESENTER_ICON_SIZE.MIN);
  const caret = hiIconHtml(PresenterIcon.CARET_RIGHT, PRESENTER_ICON_SIZE.HELP);
  const outputHelp = 'How much detail is included when you copy or export the run';
  const reactHelp = 'Include React component paths in exported run state when available';
  const hideHelp = 'Hide the Reticle HUD until you reload the page';
  const harnessHelp = HARNESS_HELP;
  const tallyHelp = 'Show the pass/fail score pill in the toolbar';
  const timestampsHelp = 'Show relative timestamps on each activity-log row';
  const autoChatHelp =
    'On by default. Opens the agent chat by itself when a session starts and when you expand the HUD. Off leaves the toolbar bare until you ask for the chat.';
  const motionHelp = 'Reduce HUD animations for accessibility';
  const spotlightHelp =
    'On by default. Shows one short line under the agent pointer: Reticle news or a tip. Off shows none, sponsored lines included.';
  const sponsoredHelp =
    'Off by default. When on, Spotlight may show a sponsored line that your Reticle platform sends. It is always labelled Sponsored.';
  const glowHelp =
    'Glow the page edges in the status colour while a session is live. Off keeps the HUD signals and leaves your app alone.';
  return `<div ${SETTINGS_PANEL_ATTR} class="reticle-settings ${HUD_SURFACE_CLASS}" role="region" aria-label="Reticle settings" aria-hidden="true">
    <div class="reticle-settings-inner">
      <div class="reticle-settings-head">
        <span class="reticle-settings-title">Settings</span>
        <button type="button" ${SETTINGS_CLOSE_ATTR} class="reticle-settings-close" title="Close settings" aria-label="Close settings">${close}</button>
      </div>
      <div class="reticle-settings-body">
        <div class="reticle-settings-section">Session</div>
        <div class="reticle-settings-row">
          ${settingsLabel(SETTING_TEXT.outputDetail[0], outputHelp, SETTING_TEXT.outputDetail[1])}
          <button type="button" class="reticle-settings-cycle" data-reticle-settings-cycle="outputDetail"><span data-reticle-cycle-label></span><span class="reticle-settings-dots" data-reticle-cycle-dots></span></button>
        </div>
        ${settingsToggleRow('autoOpenChat', autoChatHelp)}
        ${settingsToggleRow('showTimestamps', timestampsHelp)}
        ${settingsToggleRow('showTally', tallyHelp)}
        ${settingsToggleRow('showSpotlight', spotlightHelp)}
        ${settingsToggleRow('showSponsored', sponsoredHelp)}
        <div class="reticle-settings-section">Inspector</div>
        ${settingsToggleRow('reactComponents', reactHelp, 'data-reticle-settings-react-row')}
        <div class="reticle-settings-section">Interaction</div>
        ${settingsCheckRow('blockPageInteractions', true)}
        ${settingsCheckRow('clearOnCopy', false)}
        ${settingsToggleRow('hideUntilRestart', hideHelp)}
        ${settingsToggleRow('harnessEnabled', harnessHelp, `${SETTINGS_HARNESS_ROW_ATTR} hidden`)}
        ${settingsToggleRow('reduceMotion', motionHelp)}
        <div class="reticle-settings-section">Account</div>
        <div class="reticle-settings-row" ${SETTINGS_ACCOUNT_ROW_ATTR} hidden>
          ${settingsLabel(SETTING_TEXT.workspace[0], ACCOUNT_HELP, SETTING_TEXT.workspace[1])}
          <span ${SETTINGS_ACCOUNT_ATTR}></span>
        </div>
        <div class="reticle-settings-section">Status theme</div>
        ${settingsToggleRow('ambientGlow', glowHelp)}
        <div class="reticle-settings-themes" data-reticle-settings-themes></div>
        <div class="reticle-settings-section">Help</div>
        <div class="reticle-settings-foot">
        <button type="button" class="reticle-settings-reset" data-reticle-settings-reset>Reset HUD position</button>
        <button type="button" class="reticle-settings-link" data-reticle-settings-mcp>MCP setup guide<span class="reticle-settings-link-caret" aria-hidden="true">${caret}</span></button>
        <a class="reticle-settings-link" data-reticle-feedback-email href="${FOUNDER_MAILTO}" target="_blank" rel="noopener noreferrer" title="${FEEDBACK_TEXT.EMAIL_TITLE}">${FEEDBACK_TEXT.EMAIL}<span class="reticle-settings-link-caret" aria-hidden="true">${caret}</span></a>
        <a class="reticle-settings-link" data-reticle-feedback-call href="${DISCOVERY_CALL_URL}" target="_blank" rel="noopener noreferrer" title="${FEEDBACK_TEXT.CALL_TITLE}">${FEEDBACK_TEXT.CALL}<span class="reticle-settings-link-caret" aria-hidden="true">${caret}</span></a>
        <p class="reticle-settings-kill-sub" ${SDK_VERSION_ATTR}>${SDK_VERSION_TEXT.UNKNOWN}</p>
        <div class="reticle-settings-kill-row">
          <button type="button" class="reticle-settings-kill" ${KILL_ATTR}><span data-reticle-kill-label>${KILL_TEXT.LABEL}</span></button>
          <p class="reticle-settings-kill-sub">${KILL_TEXT.WARNING}</p>
        </div>
        </div>
      </div>
    </div>
  </div>`;
}

export interface SettingsHost {
  onHideUntilRestart?: () => void;
  /** Kill Reticle was confirmed: disconnect the SDK from this page. */
  onKill?: () => void;
  /**
   * The harness switch was flipped. Carries the DESIRED state, not "toggle": the shell forwards it
   * to the daemon, which writes it to the platform, and a duplicate `true` is harmless where a
   * duplicate toggle would undo itself.
   */
  onHarness?: (enabled: boolean) => void;
  onSettingsChange?: (settings: PresenterSettings) => void;
  onBeforeOpen?: () => void;
}

/** Apply persisted settings onto the overlay + dock. */
function applyPresenterSettings(root: HTMLElement, settings: PresenterSettings): void {
  const theme = statusTheme(settings.statusThemeId);
  root.style.setProperty('--reticle-mark-accent', theme.active);
  root.style.setProperty('--reticle-accent', theme.active);
  root.style.setProperty('--reticle-c-active', theme.active);
  root.style.setProperty('--reticle-c-idle', theme.idle);
  root.style.setProperty('--reticle-c-ended', theme.ended);
  root.setAttribute(AMBIENT_GLOW_ATTR, settings.ambientGlow ? '1' : '0');
  if (settings.hideUntilRestart) {
    root.setAttribute(HIDDEN_UNTIL_RESTART_ATTR, '1');
  } else {
    root.removeAttribute(HIDDEN_UNTIL_RESTART_ATTR);
  }
  root.setAttribute(LOG_TIMESTAMPS_ATTR, settings.showTimestamps ? '1' : '0');
  root.setAttribute(REDUCE_MOTION_ATTR, settings.reduceMotion ? '1' : '0');
  const tally = root.querySelector('[data-reticle-tally]');
  if (tally instanceof HTMLElement && !settings.showTally) {
    tally.setAttribute('hidden', '');
  }
}

/**
 * Toggle the full-page blocker. Only active while annotate mode is live AND the user opted in -
 * never on a collapsed FAB, so real hover/click on the host app still works.
 */
export function syncPageBlocker(
  root: HTMLElement,
  settings: PresenterSettings,
  annotateLive: boolean,
): void {
  root.setAttribute(BLOCK_ATTR, settings.blockPageInteractions && annotateLive ? '1' : '0');
}

/** Blocker node - sits under Reticle UI, above the host page. */
export function blockerHtml(): string {
  return '<div data-reticle-blocker aria-hidden="true"></div>';
}

export class PresenterSettingsPanel {
  #root: HTMLElement | undefined;
  #panel: HTMLElement | undefined;
  #btn: HTMLElement | undefined;
  #host: SettingsHost;

  constructor(host: SettingsHost = {}) {
    this.#host = host;
    activeSettings = loadPresenterSettings();
  }

  contains(node: Node): boolean {
    return true === this.#panel?.contains(node);
  }

  mount(root: HTMLElement): void {
    this.#root = root;
    const panel = root.querySelector(`[${SETTINGS_PANEL_ATTR}]`);
    this.#panel = panel instanceof HTMLElement ? panel : undefined;
    this.#panel?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    const btn = root.querySelector(`[${SETTINGS_BTN_ATTR}]`);
    this.#btn = btn instanceof HTMLElement ? btn : undefined;
    const closeBtn = root.querySelector(`[${SETTINGS_CLOSE_ATTR}]`);
    if (closeBtn instanceof HTMLElement) {
      setHiIcon(closeBtn, PresenterIcon.REMOVE, PRESENTER_ICON_SIZE.MIN);
    }
    if (this.#btn !== undefined) {
      // The icon is set here; the name under it, from the shell's markup, is kept across the swap.
      const label = this.#btn.querySelector('.reticle-nav-label');
      setHiIcon(this.#btn, PresenterIcon.GEAR, PRESENTER_ICON_SIZE.TOOLBAR);
      if (null !== label) this.#btn.append(label);
      this.#btn.addEventListener('click', (e) => {
        e.stopPropagation();
        // A tab selects its page, like the four beside it; the panel's × closes it.
        this.open();
      });
    }
    root
      .querySelector(`[data-reticle-settings-cycle="outputDetail"]`)
      ?.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = OUTPUT_DETAIL_OPTIONS.findIndex((o) => o.value === activeSettings.outputDetail);
        const next = OUTPUT_DETAIL_OPTIONS[(idx + 1) % OUTPUT_DETAIL_OPTIONS.length];
        if (next !== undefined) this.#update({ outputDetail: next.value });
      });
    // Help is a hover title for a mouse, and nothing at all for a touch or a click. A click shows
    // the same sentence under its row, and a second click puts it away.
    for (const help of root.querySelectorAll<HTMLElement>('.reticle-settings-help')) {
      help.setAttribute('aria-expanded', 'false');
      help.addEventListener('click', (e) => {
        e.stopPropagation();
        const row = help.closest('.reticle-settings-row');
        if (null === row) return;
        const shown = row.querySelector(`[${HELP_TEXT_ATTR}]`);
        if (null !== shown) {
          shown.remove();
          help.setAttribute('aria-expanded', 'false');
          return;
        }
        const text = document.createElement('p');
        text.className = 'reticle-settings-helptext';
        text.setAttribute(HELP_TEXT_ATTR, '');
        text.textContent = help.getAttribute('title') ?? '';
        row.appendChild(text);
        help.setAttribute('aria-expanded', 'true');
      });
    }
    for (const toggle of root.querySelectorAll(`[${SETTING_KEY_ATTR}]`)) {
      const activateToggle = (): void => {
        if (!(toggle instanceof HTMLElement)) return;
        const key = toggle.getAttribute(SETTING_KEY_ATTR);
        if ('harnessEnabled' === key) {
          // Emitted, never stored. The platform owns this switch because the dashboard offers the
          // same one, and a panel that kept its own copy would disagree with the console the first
          // time somebody used both. The state comes back on the next snapshot.
          if ('true' === toggle.getAttribute('aria-disabled')) return;
          const next = 'true' !== toggle.getAttribute('aria-checked');
          // Optimistic, and safe to be: a failed write shows up as the switch springing back when
          // the next snapshot lands, which is a truthful outcome rather than a stuck one.
          toggle.setAttribute('aria-checked', next ? 'true' : 'false');
          this.#host.onHarness?.(next);
        } else if ('reactComponents' === key) {
          this.#update({ reactComponents: !activeSettings.reactComponents });
        } else if ('hideUntilRestart' === key) {
          const next = !activeSettings.hideUntilRestart;
          this.#update({ hideUntilRestart: next });
          if (next) this.#host.onHideUntilRestart?.();
        } else if ('showTally' === key) {
          this.#update({ showTally: !activeSettings.showTally });
        } else if ('autoOpenChat' === key) {
          this.#update({ autoOpenChat: !activeSettings.autoOpenChat });
        } else if ('showTimestamps' === key) {
          this.#update({ showTimestamps: !activeSettings.showTimestamps });
        } else if ('showSpotlight' === key) {
          this.#update({ showSpotlight: !activeSettings.showSpotlight });
        } else if ('showSponsored' === key) {
          this.#update({ showSponsored: !activeSettings.showSponsored });
        } else if ('reduceMotion' === key) {
          this.#update({ reduceMotion: !activeSettings.reduceMotion });
        } else if ('ambientGlow' === key) {
          this.#update({ ambientGlow: !activeSettings.ambientGlow });
        }
      };
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        activateToggle();
      });
      toggle.addEventListener('keydown', (e) => {
        if (e instanceof KeyboardEvent && (' ' === e.key || 'Enter' === e.key)) {
          e.preventDefault();
          e.stopPropagation();
          activateToggle();
        }
      });
    }
    for (const check of root.querySelectorAll('[data-reticle-check]')) {
      const activate = (): void => {
        if (!(check instanceof HTMLElement)) return;
        const key = check.getAttribute('data-reticle-check');
        if ('clearOnCopy' === key) {
          this.#update({ clearOnCopy: !activeSettings.clearOnCopy });
        } else if ('blockPageInteractions' === key) {
          this.#update({ blockPageInteractions: !activeSettings.blockPageInteractions });
        }
      };
      const row = check.closest('[data-reticle-check-row]');
      row?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target instanceof HTMLElement && e.target.classList.contains('reticle-settings-help'))
          return;
        activate();
      });
      check.addEventListener('keydown', (e) => {
        if (e instanceof KeyboardEvent && (' ' === e.key || 'Enter' === e.key)) {
          e.preventDefault();
          activate();
        }
      });
    }
    root.querySelector('[data-reticle-settings-mcp]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      window.open(MCP_DOCS_URL, '_blank', 'noopener,noreferrer');
    });
    root.querySelector('[data-reticle-settings-reset]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const dock = root.querySelector(`[${DOCK_ATTR}]`);
      if (dock instanceof HTMLElement) resetHudDockPosition(dock);
    });
    root.querySelector(`[${KILL_ATTR}]`)?.addEventListener('click', (e) => {
      e.stopPropagation();
      const kill = e.currentTarget;
      if (!(kill instanceof HTMLElement)) return;
      if ('1' === kill.getAttribute('data-armed')) {
        this.#host.onKill?.();
        return;
      }
      kill.setAttribute('data-armed', '1');
      const label = kill.querySelector('[data-reticle-kill-label]');
      if (label !== null) label.textContent = KILL_TEXT.ARMED;
    });
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });
    this.#buildThemes();
    this.#syncUi();
    applyPresenterSettings(root, activeSettings);
    this.#host.onSettingsChange?.(activeSettings);
  }

  /**
   * Fill or hide the harness row.
   *
   * Safe before mount and after teardown: the panel simply has no root, and the next snapshot after
   * a mount paints it. The daemon pushes far more often than somebody opens Settings.
   */
  paintHarness(config: HarnessConfig | undefined): void {
    const root = this.#panel;
    if (root === undefined) return;
    paintHarnessRow(root, config);
  }

  teardown(): void {
    this.#root = undefined;
    this.#panel = undefined;
    this.#btn = undefined;
  }

  isOpen(): boolean {
    return '1' === this.#root?.getAttribute(SETTINGS_ATTR);
  }

  open(): void {
    if (this.#root === undefined) return;
    this.#host.onBeforeOpen?.();
    this.#root.setAttribute(SETTINGS_ATTR, '1');
    this.#panel?.setAttribute('aria-hidden', 'false');
    this.#btn?.setAttribute('data-active', '1');
    this.#syncDockLayout();
  }

  close(): void {
    if (this.#root === undefined) return;
    const kill = this.#panel?.querySelector(`[${KILL_ATTR}]`);
    if (kill instanceof HTMLElement) {
      kill.removeAttribute('data-armed');
      const label = kill.querySelector('[data-reticle-kill-label]');
      if (label !== null) label.textContent = KILL_TEXT.LABEL;
    }
    this.#root.setAttribute(SETTINGS_ATTR, '0');
    this.#panel?.setAttribute('aria-hidden', 'true');
    this.#btn?.setAttribute('data-active', '0');
    this.#syncDockLayout();
  }

  #syncDockLayout(): void {
    if (this.#root === undefined) return;
    const dock = findDock(this.#root);
    if (dock !== undefined) scheduleSyncDockLayout(dock, this.#root);
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  #update(patch: Partial<PresenterSettings>): void {
    const next = patchSettings(patch);
    if (this.#root !== undefined) applyPresenterSettings(this.#root, next);
    this.#syncUi();
    this.#host.onSettingsChange?.(next);
  }

  #syncUi(): void {
    const s = activeSettings;
    const label = this.#panel?.querySelector('[data-reticle-cycle-label]');
    if (label !== null && label !== undefined) {
      label.textContent =
        OUTPUT_DETAIL_OPTIONS.find((o) => o.value === s.outputDetail)?.label ?? 'Standard';
    }
    const dots = this.#panel?.querySelector('[data-reticle-cycle-dots]');
    if (dots !== null && dots !== undefined) {
      dots.replaceChildren(
        ...OUTPUT_DETAIL_OPTIONS.map((o) => {
          const dot = document.createElement('span');
          dot.className = 'reticle-settings-dot';
          dot.setAttribute('data-on', o.value === s.outputDetail ? '1' : '0');
          return dot;
        }),
      );
    }
    this.#paintToggle('reactComponents', s.reactComponents);
    this.#paintToggle('hideUntilRestart', s.hideUntilRestart);
    this.#paintToggle('showTally', s.showTally);
    this.#paintToggle('autoOpenChat', s.autoOpenChat);
    this.#paintToggle('showTimestamps', s.showTimestamps);
    this.#paintToggle('reduceMotion', s.reduceMotion);
    this.#paintToggle('ambientGlow', s.ambientGlow);
    this.#paintCheck('clearOnCopy', s.clearOnCopy);
    this.#paintCheck('blockPageInteractions', s.blockPageInteractions);
    for (const chip of this.#panel?.querySelectorAll('[data-reticle-theme]') ?? []) {
      if (chip instanceof HTMLElement) {
        chip.setAttribute(
          'data-on',
          chip.getAttribute('data-reticle-theme') === s.statusThemeId ? '1' : '0',
        );
      }
    }
  }

  #paintToggle(key: string, on: boolean): void {
    const el = this.#panel?.querySelector(`[${SETTING_KEY_ATTR}="${key}"]`);
    if (el instanceof HTMLElement) {
      el.setAttribute('data-on', on ? '1' : '0');
      el.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  #paintCheck(key: string, on: boolean): void {
    const el = this.#panel?.querySelector(`[data-reticle-check="${key}"]`);
    if (el instanceof HTMLElement) {
      el.setAttribute('data-on', on ? '1' : '0');
      el.setAttribute('aria-checked', on ? 'true' : 'false');
      el.textContent = on ? '✓' : '';
    }
  }

  /** One row of themes: each chip shows the whole set - active, idle, ended - in order. */
  #buildThemes(): void {
    const host = this.#panel?.querySelector('[data-reticle-settings-themes]');
    if (null === host || undefined === host) return;
    host.replaceChildren(
      ...STATUS_THEMES.map((t) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'reticle-settings-theme';
        btn.setAttribute('data-reticle-theme', t.id);
        btn.title = t.label;
        btn.setAttribute('aria-label', `${t.label} status theme`);
        for (const color of [t.active, t.idle, t.ended]) {
          const band = document.createElement('span');
          band.className = 'reticle-settings-theme-band';
          band.style.background = color;
          btn.appendChild(band);
        }
        const name = document.createElement('span');
        name.className = 'reticle-settings-theme-name';
        name.textContent = t.label;
        btn.appendChild(name);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.#update({ statusThemeId: t.id });
        });
        return btn;
      }),
    );
  }
}
