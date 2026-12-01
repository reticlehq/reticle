import { type HarnessDrive, type PresenterTone } from '@reticlehq/core';
import {
  HudCorner,
  HudVisibility,
  HUD_RELOAD_TO_RESTORE,
  HumanControlKind,
  ReticleCommand,
  PresenterMode,
  SessionState,
  isPresenterTone,
  isSessionState,
} from '@reticlehq/core/page';
import { refs } from '@/dom/addressing/refs.js';
import { UNREACHABLE_HEADLINE, unreachableMessage } from '@/transport/unreachable-message.js';
import { actionVerb } from './chrome/presenter-verbs.js';
import { nativeSetTimeout, nativeClearTimeout, nativeNow } from '@/timers/native/native-timers.js';
import {
  LOG_KIND,
  LOG_RESULT,
  CHIP_LABEL,
  LOG_ACTOR,
  DATA_RETICLE_LOG,
  clampLogMax,
  formatElapsed,
  humanDuration,
  appendLogRow,
  clearLogRows,
  trimLogRows,
  type LogActor,
  type LogKind,
  type LogResult,
  type LogHandle,
} from './chrome/presenter-log.js';
import { PRESENTER_CSS } from './presenter-styles.js';
import { HudShell } from './presenter-shell.js';
import { HARNESS_LOG_ATTR } from './presenter-harness-row.js';
import { platformDetails } from './presenter-account.js';
import { parseImpactSnapshot } from './chrome/presenter-report-copy.js';
import { scheduleSyncDockLayout } from './presenter-dock-layout.js';
import {
  applyHudPosition,
  clampHudPosition,
  hudLayoutBox,
  resetHudDockPosition,
} from './presenter-hud-position.js';
import {
  BorderMode,
  DEFAULT_BORDER_MODE,
  DOCK_ATTR,
  HIDDEN_UNTIL_RESTART_ATTR,
  DATA_BUSY,
  BUSY_OFF,
  effectivePaceMs,
  IDLE_AFTER_MS,
  HEARTBEAT_MS,
  IDLE_NOTICE_MS,
  IDLE_END_MS,
  IDLE_END_MIN_MS,
  ACT_STRIP,
  STATE_ATTR,
  UNREACHABLE_STATE,
  GLOW_FADE_MS,
  GLOW_ON,
  GLOW_OFF,
  DATA_ON,
  THROTTLED_ATTR,
  LIVENESS_ATTR,
  MARKERS_BTN_ATTR,
  CLEAR_MARKS_ATTR,
  COPY_MARKS_ATTR,
  MARKS_ROW_ATTR,
  MARK_COUNT_ATTR,
  type PresenterOptions,
} from './presenter-config.js';
import { buildRunState, type PresenterRunState } from './presenter-run-state.js';
import {
  moveCursor,
  pointerHtml,
  ringAround,
  rippleIfClick,
  pace,
} from './chrome/presenter-effects.js';
import { GlowController } from './presenter-glow.js';
import { PresenterIcon, PRESENTER_ICON_SIZE, hiIcon } from './icons/presenter-icons.js';
import { renderTally } from './chrome/presenter-tally.js';
import {
  CONTROLS_BANNER_HTML,
  CONTROLS_MARKS_HTML,
  CONTROLS_FOOT_HTML,
  CONTROLS_STATUS_HTML,
  ENDED_FADE_MS,
  ControlPanel,
  type ControlHandler,
} from './presenter-controls.js';
import {
  statusTheme,
  blockerHtml,
  getPresenterSettings,
  OutputDetail,
  syncPageBlocker,
  type PresenterSettings,
  paintSdkVersion,
} from './presenter-settings.js';
import { Annotator, type AnnotatorChrome } from '@/review/annotator.js';
import { shouldAutoOpenChat, shouldReopenPanel } from './presenter-shell.js';
import { installHudTelemetry } from './hud-telemetry.js';
import { PlanBoard, parsePlanView } from './presenter-plan.js';
import {
  claimLog,
  readRememberedLog,
  rememberLog,
  type RememberedRow,
} from './chrome/log-memory.js';
import { trustedHtml } from '../dom/trusted-html.js';
import { fillSecret } from '@/actions/value-input.js';
import { ASK_CSS, AskCard } from './ask/ask-card.js';
import { PointerTip, TIP_CSS } from './ask/pointer-tip.js';

/** How long the copy button shows it worked. */
const COPIED_FLASH_MS = 1600;
// Re-export the config surface so the public import path (`./presenter.js`) is unchanged.
export { GlowPhase } from './presenter-config.js';
export type { PresenterOptions } from './presenter-config.js';
export { LOG_KIND, LOG_RESULT } from './chrome/presenter-log.js';
export type { LogHandle } from './chrome/presenter-log.js';
export type { ControlIntent, ControlHandler } from './presenter-controls.js';

type RunLogEntry = { at: number; kind: LogKind; text: string; result?: LogResult };
// Presenter / transparency layer: a human watches the agent work. Glowing border while
// active, a synthetic cursor that flies to targets, click/hover/type effects, and a HUD that
// shows the current action + the agent's narrated intent. All nodes carry data-reticle-* attrs
// so they're excluded from snapshots/observers (see dom-ignore.ts).
/** On the overlay while the computer realm's HUD shows the run. */
const ELSEWHERE_ATTR = 'data-reticle-elsewhere';

export class Presenter {
  #paceMs: number;
  #root: HTMLElement | undefined;
  #glow: HTMLElement | undefined;
  #cursor: HTMLElement | undefined;
  #ring: HTMLElement | undefined;
  #hud: HTMLElement | undefined;
  #actLine: HTMLElement | undefined;
  #actStrip: HTMLElement | undefined;
  /** Label inside the minimised-chat capsule; mirrors the act strip. */
  #chatPillText: HTMLElement | undefined;
  /** Age of the last action, shown in the capsule's own slot. */
  #chatPillTime: HTMLElement | undefined;
  #chip: HTMLElement | undefined;
  /** Live verdict tally (✓N ✗M) in the header - the running testing score the human watches. */
  #tally: HTMLElement | undefined;
  #tallied = { passes: 0, fails: 0 };
  #mode: PresenterMode = PresenterMode.IDLE;
  #now: () => number;
  #heartbeatMs: number;
  #idleNoticeMs: number;
  #borderMode: BorderMode;
  /** The glow / activity state machine (border shimmer + cursor visibility from activity timing). */
  #glowCtl: GlowController;
  /** Liveness: the most recent action text + a 1s ticker that ages it into an "idle · {dur}" clock. */
  #lastActionText = '';
  /** Who made the last logged action: after the Harness's, nobody is "planning" the next one. */
  #lastActor: LogActor | undefined;
  #heartbeatTimer: ReturnType<typeof nativeSetTimeout> | undefined;
  /** Session lifecycle: idle-end window (tweakable), session id, start/end cursors, structured run log. */
  #idleEndMs: number;
  #sessionId: string;
  #startMs: number | undefined;
  #endMs: number | undefined;
  #runLog: RunLogEntry[] = [];
  /** Tracks sessionStart/sessionEnd so both are idempotent (no strobe / no spurious off-write). */
  #sessionActive = false;
  /** The agent's first row already opened the chat in this page load. */
  #agentOpened = false;
  // v2: narration + action status accumulate in a persistent, timestamped, scrollable log.
  #logMax: number;
  #log: HTMLElement | undefined;
  /** The Harness page's own log: every row the Harness drove or said. */
  #harnessLog: HTMLElement | undefined;
  /** The Harness run the HUD last saw, so a new one starts on a clean Harness log. */
  #harnessRunId: string | undefined;
  /** Steps of the Harness run driving now, so the header says the Harness is testing. */
  #harnessSteps: number | undefined;
  #plan = new PlanBoard();
  #tip = new PointerTip();
  #ask = new AskCard({
    emit: (intent) => this.#onControl?.(intent),
    fillSecret: (ref, value) => fillSecret((r) => refs.resolve(r), ref, value),
  });
  /** The rows on screen, as they are kept across a reload. */
  #remembered: RememberedRow[] = [];
  /** now of the first row, the baseline for the +elapsed timestamps. */
  #logBaseMs: number | undefined;
  // Live-control panel: the two-way control surface (Pause/Resume + End + message Send).
  #onControl: ControlHandler | undefined;
  readonly #onHudUse: PresenterOptions['onHudUse'];
  #hudTelemetryTeardown: (() => void) | undefined;
  #panel: ControlPanel;
  #shell: HudShell;
  #annotator: Annotator | undefined;
  #removed = false;
  constructor(options: PresenterOptions = {}) {
    this.#paceMs = effectivePaceMs(options.paceMs);
    this.#now = options.now ?? nativeNow;
    this.#heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    this.#idleNoticeMs = options.idleNoticeMs ?? IDLE_NOTICE_MS;
    this.#idleEndMs = options.idleEndMs ?? IDLE_END_MS;
    this.#sessionId = options.sessionId ?? '';
    this.#borderMode = options.border ?? DEFAULT_BORDER_MODE;
    this.#glowCtl = new GlowController({
      now: this.#now,
      idleAfterMs: options.idleAfterMs ?? IDLE_AFTER_MS,
      glowFadeMs: options.glowFadeMs ?? GLOW_FADE_MS,
      borderMode: this.#borderMode,
      setMode: (mode) => this.setMode(mode),
    });
    this.#logMax = clampLogMax(options.logMax);
    this.#onControl = options.onControl;
    this.#onHudUse = options.onHudUse;
    this.#panel = new ControlPanel({
      emit: (kind, text) => this.#onControl?.(text !== undefined ? { kind, text } : { kind }),
      logHuman: (text) => {
        this.log(LOG_KIND.HUMAN, text);
      },
      endedFadeMs: options.endedFadeMs ?? ENDED_FADE_MS,
      runState: () => this.runState(),
      clearRunLog: () => this.#clearRunLog(),
      onStateChange: () => this.#syncAnnotator(),
    });
    this.#shell = new HudShell({
      onChatOpen: () => this.#shell.pulseFab(false),
      onExpand: () => this.#syncAnnotator(),
      onAnnotateToggle: () => this.#syncAnnotator(),
      onCollapse: () => this.#syncAnnotator(),
      // The panel's sync button, onto the same browser→bridge channel the pause, resume and ▶
      // replay controls already use. A new control on an existing channel, not a new channel.
      onSyncNow: () => this.#onControl?.({ kind: HumanControlKind.SYNC }),
      onSignIn: () => this.#onControl?.({ kind: HumanControlKind.SIGNIN }),
      onHarness: (enabled) =>
        this.#onControl?.({ kind: HumanControlKind.HARNESS, text: enabled ? 'on' : 'off' }),
      onHarnessRun: (persona) =>
        this.#onControl?.({
          kind: HumanControlKind.HARNESS_RUN,
          ...(persona === undefined ? {} : { text: persona }),
        }),
      onHarnessStop: () => this.#onControl?.({ kind: HumanControlKind.HARNESS_STOP }),
      onHarnessLink: () => this.#onControl?.({ kind: HumanControlKind.HARNESS_LINK }),
      settings: {
        onBeforeOpen: () => {
          if (this.#shell.isCollapsed()) this.#shell.expand();
        },
        onHideUntilRestart: () => this.#applyHideUntilRestart(),
        onKill: () => options.onKill?.(),
        onSettingsChange: (s) => this.#onSettingsChange(s),
        // Emitted like every other human control. The panel does not store this: the platform owns
        // it, because the dashboard offers the same switch.
        onHarness: (enabled) =>
          this.#onControl?.({ kind: HumanControlKind.HARNESS, text: enabled ? 'on' : 'off' }),
      },
    });
    this.#shell.setProjectId(options.projectId);
  }
  /** Setter so reticle.ts can wire the control callback after construction. */
  setControlHandler(handler: ControlHandler): void {
    this.#onControl = handler;
  }
  /** Current live-control session state mirrored onto the panel (data-reticle-state). */
  get state() {
    return this.#panel.state;
  }
  /** Whether a run is currently being presented (false before the agent's first activity / after end). */
  get sessionActive() {
    return this.#sessionActive;
  }
  /** Drive the panel's live-control visual state (server-push / agent path; never emits). */
  setState(state: SessionState, text?: string, tone?: PresenterTone): void {
    this.#panel.setState(state, text, tone);
  }
  /** Apply a bridge→browser presenter push: PRESENTER (state echo) or FLOWS (replay list, the human's
   * no-agent replay surface). Owns the wire parsing so the SDK dispatcher stays a thin router;
   * setState-only so an echo can't re-emit. */
  /** Re-scope the replay-flow chips to the current page (called by the SDK on route change). */
  refilterFlows() {
    this.#panel.refilterFlows();
  }
  /** Name the SDK version this page runs, in settings. Called by the SDK, which holds it. */
  showSdkVersion(version: string | undefined): void {
    if (this.#root !== undefined) paintSdkVersion(this.#root, version);
  }
  handlePush(command: { name: string; args: Record<string, unknown> }): void {
    const a = command.args;
    if (command.name === ReticleCommand.FLOWS) return void this.#panel.setFlows(a['flows']);
    if (command.name === ReticleCommand.FLOW_PROGRESS) return void this.#panel.setFlowProgress(a);
    if (command.name === ReticleCommand.ASK) {
      return void this.#ask.show(a);
    }
    if (command.name === ReticleCommand.PLAN) {
      const view = parsePlanView(a);
      if (view !== undefined) this.#plan.paint(view);
      return;
    }
    if (command.name === ReticleCommand.IMPACT) {
      const snapshot = parseImpactSnapshot(a['snapshot']);
      if (snapshot !== undefined) {
        this.#shell.report.setSnapshot(snapshot);
        // The toolbar capsule too, from the same push. Signing in happens in a terminal while this
        // page stays open, so the chrome has to learn about it from the next snapshot rather than
        // from the mount it missed.
        // The menu's detail rows come from the SAME snapshot as the avatar, so the two can never
        // describe different moments. Project counts, not machine-wide: the question the menu answers
        // is "what has happened HERE".
        this.#shell.paintNotices(snapshot.notices);
        // Same snapshot, same moment: the switch cannot disagree with the card above it.
        this.#shell.paintHarness(snapshot.harnessConfig);
        this.#shell.paintHarnessDrive(snapshot.harnessDrive, snapshot.lastDrive);
        this.#paintHarnessRun(snapshot.harnessDrive);
        this.#shell.paintAgent(snapshot.agent);
        this.#shell.paintImpact(snapshot.project.counts.verdicts);
        const owner = true === snapshot.account?.signedIn ? snapshot.account.email : undefined;
        if (claimLog(owner)) this.#clearRunLog();
        this.#shell.paintAccount(snapshot.account, snapshot.dashboardUrl, {
          projectName: snapshot.projectName,
          dashboardUrl: snapshot.dashboardUrl,
          verdicts: snapshot.project.counts.verdicts,
          defects: snapshot.project.counts.failed,
          ...platformDetails(snapshot.harnessConfig, snapshot.sync),
        });
      }
      return;
    }
    const state = a['state'];
    const tone = a['tone'];
    const text = 'string' === typeof a['text'] && a['text'].length > 0 ? a['text'] : undefined;
    if (isSessionState(state)) this.setState(state, text, isPresenterTone(tone) ? tone : undefined);
  }
  /** Current cap on accumulated log rows. */
  get logMax() {
    return this.#logMax;
  }
  set logMax(n) {
    this.#logMax = clampLogMax(n);
    this.#pruneLog();
  }
  mount() {
    if (this.#root !== undefined || 'undefined' === typeof document) return;
    const style = document.createElement('style');
    style.setAttribute('data-reticle-overlay', '');
    style.textContent = PRESENTER_CSS + ASK_CSS + TIP_CSS;
    document.head.appendChild(style);
    const root = document.createElement('div');
    root.setAttribute('data-reticle-overlay', '');
    // The mode rides ON the status row, next to the dot and the elapsed time it already reports.
    // A sibling BELOW the strip, hidden except while reading or acting, would pop a block into the
    // panel and take it away again on every tool call — which reads as a second UI flashing in rather
    // than as the one status line changing what it says.
    const actStrip = `<div class="reticle-act-strip" data-liveness="idle"><span class="reticle-act-dot" aria-hidden="true"></span><span class="reticle-act" data-reticle-act-line>${ACT_STRIP.READY}</span>${CONTROLS_BANNER_HTML}<span class="reticle-chip" data-reticle-chip></span><div class="reticle-act-actions">${CONTROLS_STATUS_HTML}</div></div>`;
    root.innerHTML = trustedHtml(`
      ${blockerHtml()}
      <div data-reticle-glow></div>
      <div data-reticle-cursor>${pointerHtml()}</div>
      <div data-reticle-ring></div>
      ${HudShell.dockHtml(actStrip, '', DATA_RETICLE_LOG, CONTROLS_MARKS_HTML, CONTROLS_FOOT_HTML)}`);
    document.body.appendChild(root);
    this.#root = root;
    this.#glow = root.querySelector<HTMLElement>('[data-reticle-glow]') ?? undefined;
    this.#cursor = root.querySelector<HTMLElement>('[data-reticle-cursor]') ?? undefined;
    this.#ring = root.querySelector<HTMLElement>('[data-reticle-ring]') ?? undefined;
    this.#hud = root.querySelector<HTMLElement>('[data-reticle-hud]') ?? undefined;
    this.#actLine = root.querySelector<HTMLElement>('.reticle-act') ?? undefined;
    this.#actStrip = root.querySelector<HTMLElement>('.reticle-act-strip') ?? undefined;
    this.#chatPillText =
      root.querySelector<HTMLElement>('[data-reticle-chat-pill-text]') ?? undefined;
    this.#chatPillTime =
      root.querySelector<HTMLElement>('[data-reticle-chat-pill-time]') ?? undefined;
    this.#log = root.querySelector<HTMLElement>(`[${DATA_RETICLE_LOG}]`) ?? undefined;
    this.#harnessLog = root.querySelector<HTMLElement>(`[${HARNESS_LOG_ATTR}]`) ?? undefined;
    this.#chip = root.querySelector<HTMLElement>('[data-reticle-chip]') ?? undefined;
    this.#tally = root.querySelector<HTMLElement>('[data-reticle-tally]') ?? undefined;
    this.#shell.mount(root);
    syncPageBlocker(root, getPresenterSettings(), false);
    this.#glowCtl.setElements(this.#glow, this.#cursor);
    // The panel queries its refs, binds listeners, and paints the initial active state.
    this.#panel.mount(root, this.#glow);
    this.#plan.mount(root);
    this.#ask.mount(root, this.#cursor);
    this.#tip.mount(this.#cursor);
    if (this.#onHudUse !== undefined) {
      this.#hudTelemetryTeardown = installHudTelemetry(document, root, this.#onHudUse);
    }
    this.setMode(this.#mode);
    this.#restoreLog();
    this.#renderTally();
  }
  /** Repaint the rows this tab showed before the page reloaded. */
  #restoreLog(): void {
    if (this.#log === undefined || 0 < this.#remembered.length) return;
    for (const row of readRememberedLog().slice(-this.#logMax)) {
      for (const log of this.#logsFor(row.actor, true === row.summary)) {
        const handle = appendLogRow(log, row.kind, row.text, row.ts, this.#logMax, row.actor);
        if (row.result !== undefined) handle.result(row.result);
      }
      this.#logBaseMs = this.#now() - row.at;
      this.#runLog.push({
        at: row.at,
        kind: row.kind,
        text: row.text,
        ...(row.result === undefined ? {} : { result: row.result }),
      });
      this.#remembered.push(row);
    }
  }
  /** Wire annotation chrome; expanding the HUD enters annotate mode. */
  bindAnnotator(annotator: Annotator): void {
    this.#annotator = annotator;
    const root = this.#root;
    if (root === undefined) return;
    const markers = root.querySelector(`[${MARKERS_BTN_ATTR}]`);
    const clear = root.querySelector(`[${CLEAR_MARKS_ATTR}]`);
    const count = root.querySelector(`[${MARK_COUNT_ATTR}]`);
    const copy = root.querySelector(`[${COPY_MARKS_ATTR}]`);
    const row = root.querySelector(`[${MARKS_ROW_ATTR}]`);
    const chrome: AnnotatorChrome = {};
    if (row instanceof HTMLElement) chrome.copyRow = row;
    // The first note brings the Notes page forward, where the list, copy and clear live. It used to
    // open the chat, which pulled somebody adding several notes off the page they were working in.
    let marks = annotator.markCount;
    chrome.onCount = (n) => {
      if (0 === marks && n > 0) this.#shell.openView('annotations');
      marks = n;
    };
    chrome.onMarksChange = (items) => this.#shell.paintAnnotations(items);
    if (copy instanceof HTMLElement) {
      copy.addEventListener('click', (e) => {
        e.stopPropagation();
        this.#copyMarks(annotator, copy);
      });
    }
    if (markers instanceof HTMLElement) chrome.markersBtn = markers;
    if (clear instanceof HTMLElement) chrome.clearBtn = clear;
    if (count instanceof HTMLElement) chrome.countEl = count;
    annotator.attachChrome(chrome);
    annotator.setAccent(statusTheme(getPresenterSettings().statusThemeId).active);
    this.#syncAnnotator();
  }
  /** Copy every mark as a prompt, flash the button, and honour "Clear on copy/send". */
  #copyMarks(annotator: Annotator, btn: HTMLElement): void {
    const text = annotator.agentPrompt(window.location.href);
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    btn.setAttribute('data-copied', '1');
    nativeSetTimeout(() => btn.removeAttribute('data-copied'), COPIED_FLASH_MS);
    if (getPresenterSettings().clearOnCopy) annotator.clearAll();
  }
  /** Annotate whenever the HUD is open and the person asked for it - agent or no agent. */
  #syncAnnotator(): void {
    // Two things have to agree, and both are the user's: the HUD is open, and annotate is switched
    // on. NOT session state - that refuses the mode the moment the agent disconnects, which is
    // precisely when someone opens the HUD to record what they just saw. The button still lights up,
    // so the refusal is invisible: no outline, no composer, no reason.
    const live = !this.#shell.isCollapsed() && this.#shell.isAnnotateOn();
    this.#annotator?.toggle(live);
    if (this.#root !== undefined) {
      syncPageBlocker(this.#root, getPresenterSettings(), live);
    }
  }
  destroy() {
    this.#glowCtl.teardown();
    if (this.#heartbeatTimer !== undefined) nativeClearTimeout(this.#heartbeatTimer);
    this.#heartbeatTimer = undefined;
    this.#hudTelemetryTeardown?.();
    this.#hudTelemetryTeardown = undefined;
    this.#shell.teardown();
    this.#panel.teardown();
    this.#sessionActive = false;
    this.#logBaseMs = undefined;
    this.#log = undefined;
    this.#harnessLog = undefined;
    // Taken down on purpose (disconnect, or the agent removed the HUD), not by a reload: start clean.
    this.#remembered = [];
    rememberLog([]);
    this.#root?.remove();
    document.querySelectorAll('style[data-reticle-overlay]').forEach((s) => s.remove());
    this.#root = undefined;
  }
  /**
   * Session start: in 'session' border mode this fades the base border IN and keeps it on until
   * sessionEnd. Idempotent, and a no-op when unmounted or in 'busy' border mode.
   */
  sessionStart() {
    // Returning agent activity after the session ended (idle or explicit) revives it as a fresh run.
    if (this.state === SessionState.ENDED) {
      this.#revive();
      return;
    }
    if (this.#sessionActive) return;
    // A bridge that answered supersedes whatever the failed connect left on screen.
    if (UNREACHABLE_STATE === this.#root?.getAttribute(STATE_ATTR))
      this.#root.removeAttribute(STATE_ATTR);
    this.#sessionActive = true;
    this.#startMs ??= this.#now();
    this.#endMs = undefined;
    this.#showSession();
    this.#glowCtl.resetActivity(this.#now());
    this.#startHeartbeat();
    // A bridge that answered is not an agent at work: the dock only, unless the person left the
    // panel open. The agent's first row opens it (see `log`).
    if (shouldReopenPanel()) {
      this.#shell.openChat();
    }
  }
  /**
   * The bridge never answered: show that, rather than showing nothing.
   *
   * Silence makes an instrumented page with a dead bridge indistinguishable from a page with no
   * Reticle in it — overlay mounted, dock off, nothing on screen — so the user cannot tell "I forgot
   * to start the daemon" from "the install did not work". The commonest cause is the cheapest to say:
   * the port. So the HUD appears, states the URL it tried, and marks itself unreachable so it is
   * never mistaken for a live session.
   *
   * Not an error dialog and not modal: the page is the user's, and a dev overlay that shouts is one
   * they turn off. It is the same capsule they would have had, saying the one thing it knows.
   */
  showUnreachable(url: string, attempts: number): void {
    if (this.#sessionActive) return;
    this.#root?.setAttribute(STATE_ATTR, UNREACHABLE_STATE);
    // Dock and HUD, but NOT the border glow: the glow means the agent is working, and nothing is.
    const dock = this.#root?.querySelector('[data-reticle-dock]');
    dock?.setAttribute(DATA_ON, GLOW_ON);
    this.#hud?.setAttribute(DATA_ON, GLOW_ON);
    this.#lastActionText = UNREACHABLE_HEADLINE;
    this.#paintActStrip(this.#lastActionText, true);
    // The plain sentence on the row, the address and the checks one hover away for debugging.
    this.#actLine?.setAttribute('title', unreachableMessage(url, attempts));
    // The same rule as a live session: the panel opens on load only when the person left it open.
    // A page whose daemon is off is the common case between drives, and the panel then covered the
    // app on every load.
    if (shouldReopenPanel()) {
      this.#shell.openChat();
    }
  }

  /** Turn the base border (session mode) + the HUD/log on - the visible "session is live" state. */
  #showSession() {
    const dock = this.#root?.querySelector('[data-reticle-dock]');
    dock?.setAttribute(DATA_ON, GLOW_ON);
    this.#hud?.setAttribute(DATA_ON, GLOW_ON);
    // Base border persists in 'session' mode; 'busy' mode leaves it to the busy machine.
    if (this.#borderMode === BorderMode.SESSION) this.#glow?.setAttribute(DATA_ON, GLOW_ON);
  }
  /** Revive after an ended session (new agent activity): clear the ended state + glow back on. */
  #revive() {
    this.#panel.setState(SessionState.ACTIVE);
    this.#endMs = undefined;
    this.#showSession();
    this.#glowCtl.resetActivity(this.#now());
    this.#startHeartbeat();
  }
  /**
   * Session end: hides the log/HUD and (in 'session' mode) clears the base border. Idempotent; a
   * no-op without a prior sessionStart or when unmounted.
   */
  sessionEnd() {
    if (!this.#sessionActive) return;
    this.#sessionActive = false;
    this.#tip.clear();
    if (this.#heartbeatTimer !== undefined) {
      nativeClearTimeout(this.#heartbeatTimer);
      this.#heartbeatTimer = undefined;
    }
    const dock = this.#root?.querySelector('[data-reticle-dock]');
    dock?.setAttribute(DATA_ON, GLOW_OFF);
    this.#hud?.setAttribute(DATA_ON, GLOW_OFF);
    this.#shell.collapse();
    if (this.#borderMode === BorderMode.SESSION) {
      this.#glow?.setAttribute(DATA_ON, GLOW_OFF);
      this.#glow?.setAttribute(DATA_BUSY, BUSY_OFF);
    }
  }
  /**
   * Record agent activity. Idempotent while busy - only the first activity from idle/fading flips
   * the glow on, so a burst never restarts the reticle-pulse animation (no strobe). Subsequent calls
   * just refresh the last-activity timestamp and re-arm the idle check.
   */
  markActivity() {
    this.#glowCtl.markActivity();
  }
  /** Re-arm the quiet-window idle check (kept for reticle.ts's finally block). */
  scheduleIdle() {
    this.#glowCtl.scheduleIdle();
  }
  /** Test/diagnostic accessor for the current glow phase. */
  glowPhase() {
    return this.#glowCtl.phase();
  }
  /** Current intent (reading vs acting), exposed for tests + the watcher. */
  get mode() {
    return this.#mode;
  }
  /**
   * Set the presenter intent. READING shows a cyan scan + chip and hides the cursor; ACTING
   * keeps the warm cursor/ripple + chip; IDLE clears the chip. Drives color via data-reticle-mode.
   */
  setMode(mode: PresenterMode): void {
    this.#mode = mode;
    this.#root?.setAttribute('data-reticle-mode', mode);
    if (this.#chip !== undefined) {
      const label = CHIP_LABEL[mode];
      this.#chip.setAttribute('data-mode', mode);
      this.#chip.replaceChildren();
      if (label.length > 0) {
        const icon =
          mode === PresenterMode.READING
            ? PresenterIcon.VIEW
            : mode === PresenterMode.ACTING
              ? PresenterIcon.POINTER
              : undefined;
        if (icon !== undefined) this.#chip.appendChild(hiIcon(icon, PRESENTER_ICON_SIZE.CHIP));
        const labelEl = document.createElement('span');
        labelEl.className = 'reticle-chip-label';
        labelEl.textContent = label;
        this.#chip.appendChild(labelEl);
      }
    }
    // READING has no real pointer to show (synthetic-hover pointer is native-only) - hide the cursor.
    if (mode === PresenterMode.READING) this.#cursor?.setAttribute(DATA_ON, GLOW_OFF);
  }
  status(text: string): void {
    this.markActivity();
    if (this.#chatPillTime !== undefined) this.#chatPillTime.textContent = ACT_STRIP.NOW;
    this.#lastActionText = text;
    this.#paintActStrip(text, false);
  }
  /**
   * Sync act-strip text + the live/idle state.
   *
   * The liveness is mirrored onto the overlay root as well as the strip, because that is what the
   * status COLOUR resolves against: the page glow, the collapsed FAB's halo and the minimised
   * capsule all live outside the strip and still have to say whether the agent is working.
   */
  /**
   * A Harness run on this tab: a new one starts on a clean Harness log, and while it drives the
   * header says so on every page, whatever page the person is reading.
   */
  #paintHarnessRun(drive: HarnessDrive | undefined): void {
    const log = this.#harnessLog;
    if (drive !== undefined && drive.runId !== this.#harnessRunId) {
      this.#harnessRunId = drive.runId;
      if (log !== undefined) clearLogRows(log);
    }
    // The daemon keeps the drive's lines: a page reopened or reloaded mid-run shows them again.
    if (log !== undefined && 0 === log.childElementCount)
      for (const line of drive?.lines ?? [])
        appendLogRow(log, LOG_KIND.NARRATION, line, '', this.#logMax, LOG_ACTOR.HARNESS);
    const was = this.#harnessSteps;
    this.#harnessSteps = drive?.steps;
    if (drive !== undefined) this.#paintActStrip(this.#lastActionText, false);
    else if (was !== undefined) this.#paintActStrip(ACT_STRIP.READY, true);
  }
  #paintActStrip(raw: string, idle: boolean): void {
    // While the Harness drives, the header names it: "Testing · Harness · 7 steps".
    const text =
      this.#harnessSteps === undefined ? raw : ACT_STRIP.harnessTesting(this.#harnessSteps);
    if (this.#actLine !== undefined) {
      this.#actLine.textContent = text;
      this.#actLine.removeAttribute('title');
    }
    const liveness = idle ? 'idle' : 'active';
    if (this.#actStrip !== undefined) this.#actStrip.setAttribute('data-liveness', liveness);
    this.#root?.setAttribute(LIVENESS_ATTR, liveness);
    if (this.#chatPillText !== undefined) {
      // The capsule reads "logo | what the agent did | how long ago | expand", so it takes the
      // ACTION, never the composed "idle · 12s since last action" line the strip shows: the age
      // lives in its own slot next to it.
      this.#chatPillText.textContent = idle
        ? this.#lastActionText !== ''
          ? this.#lastActionText
          : ACT_STRIP.READY
        : text;
    }
  }
  /**
   * Liveness heartbeat (native 1s timer - never rAF, so it ticks in a foreground tab regardless of
   * agent activity). Once the agent has been quiet for IDLE_NOTICE_MS, the act strip shows a LIVE,
   * growing "◌ idle · {duration} since last action" - the signal that was missing when a stopped
   * agent left the panel frozen and indistinguishable from one still thinking.
   */
  #startHeartbeat() {
    if (this.#heartbeatTimer !== undefined) nativeClearTimeout(this.#heartbeatTimer);
    const tick = () => {
      this.#tickLiveness();
      this.#heartbeatTimer = nativeSetTimeout(tick, this.#heartbeatMs);
    };
    this.#heartbeatTimer = nativeSetTimeout(tick, this.#heartbeatMs);
  }
  #tickLiveness() {
    if (!this.#sessionActive || this.#actLine === undefined) return;
    if (this.state === SessionState.ENDED) return; // already ended - leave the summary
    const idleMs = this.#now() - this.#glowCtl.lastActivityMs();
    if (idleMs >= this.#idleEndMs) {
      this.#endIdle(idleMs); // crossed the idle-end window → auto-end (glow off, panel kept)
      return;
    }
    if (idleMs < this.#idleNoticeMs) return; // still active (or a brief think) - keep the action text
    /*
     * Nothing has acted in this session yet, so there is no NEXT action being planned.
     *
     * A page that has just connected and has no agent attached sat there counting — "planning next
     * action · 8s" — which invents an agent and then reports on its thinking. It is the first thing
     * a person sees on their first run, next to a tour explaining that Reticle does not make things
     * up. `Ready` is already on screen and is exactly true: connected, waiting.
     *
     * `#lastActionText` is the right test because it is set on every path that paints an action and
     * on nothing else, so "still empty" means no action has ever been painted in this session.
     */
    if ('' === this.#lastActionText) return;
    // The Harness is the one driving: "planning next action" would describe an agent that is waiting.
    if (this.#harnessSteps !== undefined) return;
    // The Harness acted last and is not driving: its run is over (a run that ended on a reload never
    // told this page so), and no agent is planning anything. Ready is what is true.
    if (LOG_ACTOR.HARNESS === this.#lastActor) {
      this.#paintActStrip(ACT_STRIP.READY, true);
      return;
    }
    const since = ACT_STRIP.SINCE_LAST;
    // Alive and between actions — NOT idle. The session is still running and the next action is
    // being decided; `#endIdle` below is the only path that says nothing more is coming.
    this.#paintActStrip(`${ACT_STRIP.PLANNING_PREFIX}${humanDuration(idleMs)}${since}`, true);
    if (this.#chatPillTime !== undefined) this.#chatPillTime.textContent = humanDuration(idleMs);
  }
  /** Auto-end after the idle window: stamp the end, drive the panel to ENDED, stop the heartbeat. */
  #endIdle(idleMs: number): void {
    this.#endMs = this.#now();
    // The one place the panel says nothing is coming. It says STOPPED rather than "idle", because
    // by this point it is not a pause — the session has ended.
    this.#panel.setState(
      SessionState.ENDED,
      `${ACT_STRIP.STOPPED_PREFIX}${humanDuration(idleMs)} quiet`,
    );
    this.#paintActStrip(ACT_STRIP.STOPPED, false);
    if (this.#heartbeatTimer !== undefined) {
      nativeClearTimeout(this.#heartbeatTimer);
      this.#heartbeatTimer = undefined;
    }
  }
  /**
   * Hide, remove, restore or move the HUD, for an agent whose test it is in the way of.
   *
   * The person can drag it or hide it from Settings; an agent had no way at all, so a HUD sitting
   * over the control under test made that control untestable. Returns what was applied.
   */
  placeHud(visibility: HudVisibility | undefined, corner: HudCorner | undefined): string[] {
    const root = this.#root;
    if (root === undefined) {
      if (this.#removed) return [HUD_RELOAD_TO_RESTORE];
      return [];
    }
    const applied: string[] = [];
    if (HudVisibility.REMOVED === visibility) {
      this.#removed = true;
      this.destroy();
      return [visibility];
    }
    if (HudVisibility.HIDDEN === visibility) root.setAttribute(HIDDEN_UNTIL_RESTART_ATTR, '1');
    if (HudVisibility.SHOWN === visibility) root.removeAttribute(HIDDEN_UNTIL_RESTART_ATTR);
    if (visibility !== undefined) applied.push(visibility);
    const dock = root.querySelector(`[${DOCK_ATTR}]`);
    if (corner !== undefined && dock instanceof HTMLElement) {
      if (HudCorner.BOTTOM_RIGHT === corner) resetHudDockPosition(dock);
      else {
        const box = hudLayoutBox(dock);
        const left = corner.endsWith('left') ? 0 : window.innerWidth;
        const top = corner.startsWith('top') ? 0 : window.innerHeight;
        const at = clampHudPosition(
          left,
          top,
          box.width,
          box.height,
          window.innerWidth,
          window.innerHeight,
        );
        applyHudPosition(dock, at.left, at.top);
      }
      applied.push(corner);
      // Which side the panel opens on follows where the HUD now sits, as it does after a drag.
      scheduleSyncDockLayout(dock, root);
    }
    return applied;
  }

  /** Agent-tunable idle-end window (reticle_session). Floored so it can't be set uselessly small. */
  /**
   * The run is shown elsewhere: the computer realm's HUD is on the screen, so this page shows no
   * HUD, no pointer and no glow, until the daemon says it may again (hud-owner.ts).
   */
  setElsewhere(elsewhere: unknown): void {
    // Only a boolean says anything: an older daemon sends no such field.
    if ('boolean' !== typeof elsewhere) {
      return;
    }
    if (elsewhere) {
      this.#root?.setAttribute(ELSEWHERE_ATTR, '1');
    } else {
      this.#root?.removeAttribute(ELSEWHERE_ATTR);
    }
  }

  setIdleEndMs(ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.#idleEndMs = Math.max(IDLE_END_MIN_MS, Math.floor(ms));
  }
  /**
   * The exported "run state" for the Copy/Export buttons - everything the page holds about this
   * run: session id, url, duration, capability surface, per-kind counts, and the full activity log.
   * (The full network/console ring-buffer lives server-side; this is the in-page run summary.)
   */
  runState(): PresenterRunState | Record<string, unknown> {
    const base = buildRunState({
      sessionId: this.#sessionId,
      state: this.state,
      startMs: this.#startMs,
      endMs: this.#endMs,
      now: this.#now(),
      runLog: this.#runLog,
    });
    const settings = getPresenterSettings();
    if (settings.outputDetail === OutputDetail.MINIMAL) {
      return {
        session: base.session,
        url: base.url,
        state: base.state,
        startedMs: base.startedMs,
        durationMs: base.durationMs,
        counts: base.counts,
      };
    }
    if (settings.outputDetail === OutputDetail.VERBOSE && settings.reactComponents) {
      return { ...base, includeReactComponents: true };
    }
    return base;
  }
  #clearRunLog(): void {
    this.#runLog = [];
    this.#remembered = [];
    rememberLog([]);
    this.#tallied = { passes: 0, fails: 0 };
    if (this.#log !== undefined) clearLogRows(this.#log);
    if (this.#harnessLog !== undefined) clearLogRows(this.#harnessLog);
    this.#renderTally();
  }
  #applyHideUntilRestart(): void {
    this.#root?.setAttribute('data-reticle-hidden', '1');
    this.#shell.collapse();
  }
  #onSettingsChange(settings: PresenterSettings): void {
    this.#annotator?.setAccent(statusTheme(settings.statusThemeId).active);
    if (!settings.showTally) {
      this.#tally?.setAttribute('hidden', '');
    } else {
      this.#renderTally();
    }
    // The same rule as everywhere else, from the one place that states it: block only while notes are
    // being added. Recomputing it here from session state blocked the app on any settings change.
    this.#syncAnnotator();
  }
  /**
   * Append an activity-log row. Accumulates (never overwrites): each call adds a timestamped row
   * with a mode chip + text. Returns a handle to stamp the row's outcome glyph (✓/✗) later, or
   * undefined when unmounted / when the text is empty after trimming.
   */
  /**
   * Where a row goes. The agent's rows to the Agent Log; the Harness's to the Harness page's log, so
   * two drivers never share one; a Harness summary (a run starting or ending) to both, because the
   * agent that asked for the run reports its result.
   */
  #logsFor(actor: LogActor | undefined, summary: boolean): HTMLElement[] {
    const agent = this.#log;
    const harness = this.#harnessLog;
    if (LOG_ACTOR.HARNESS !== actor || harness === undefined)
      return agent === undefined ? [] : [agent];
    return summary && agent !== undefined ? [agent, harness] : [harness];
  }
  log(
    kind: LogKind,
    text: string,
    result?: LogResult,
    actor?: LogActor,
    summary = false,
  ): LogHandle | undefined {
    const ms = this.#now();
    this.#glowCtl.markActivity(ms);
    this.#lastActor = actor;
    if (this.#log === undefined) return undefined;
    const trimmed = text.trim();
    if (0 === trimmed.length) return undefined;
    this.#logBaseMs ??= ms;
    // Structured run-log entry (mirrors the DOM row) for the exported run state, capped like the DOM.
    const entry =
      result !== undefined
        ? { at: ms - this.#logBaseMs, kind, text: trimmed, result }
        : { at: ms - this.#logBaseMs, kind, text: trimmed };
    this.#runLog.push(entry);
    while (this.#runLog.length > this.#logMax) this.#runLog.shift();
    const ts = formatElapsed(ms - this.#logBaseMs);
    const handles = this.#logsFor(actor, summary).map((log) =>
      appendLogRow(log, kind, trimmed, ts, this.#logMax, actor),
    );
    const handle: LogHandle = { result: (r: LogResult) => handles.forEach((h) => h.result(r)) };
    if (result !== undefined) handle.result(result);
    const kept: RememberedRow = {
      kind,
      text: trimmed,
      ts,
      at: ms - this.#logBaseMs,
      ...(actor === undefined ? {} : { actor }),
      ...(summary ? { summary: true as const } : {}),
      ...(result === undefined ? {} : { result }),
    };
    this.#remembered.push(kept);
    while (this.#remembered.length > this.#logMax) this.#remembered.shift();
    rememberLog(this.#remembered);
    this.#openForAgent(kind);
    if (this.#shell.isCollapsed()) this.#shell.pulseFab(true);
    this.#renderTally();
    // Wrap the handle so a later outcome stamp updates BOTH the DOM glyph and the run-log entry.
    return {
      result: (r: LogResult) => {
        handle.result(r);
        this.#tip.result(LOG_RESULT.PASS === r);
        entry.result = r;
        kept.result = r;
        rememberLog(this.#remembered);
        this.#renderTally(); // a deferred ✓/✗ stamp bumps the header tally
      },
    };
  }
  /**
   * The agent's first row in this page load opens the chat: now it has something to show. Once, so
   * a person who closes it keeps it closed. `autoOpenChat` and a minimise in this tab still decide.
   */
  #openForAgent(kind: LogKind): void {
    if (this.#agentOpened || LOG_KIND.HUMAN === kind) {
      return;
    }
    this.#agentOpened = true;
    if (shouldAutoOpenChat(getPresenterSettings().autoOpenChat)) {
      this.#shell.openChat();
    }
  }
  /** Repaint the header verdict tally from the run log; the side that grew gets a one-shot pop. */
  #renderTally(): void {
    if (!getPresenterSettings().showTally) {
      this.#tally?.setAttribute('hidden', '');
      return;
    }
    this.#tallied = renderTally(this.#tally, this.#runLog, this.#tallied);
  }
  /** Back-compat: narration appends to the live log (append-only, never overwrites). */
  narrate(
    text: string,
    level = 'info',
    actor: LogActor = LOG_ACTOR.AGENT,
    summary = false,
  ): LogHandle | undefined {
    const line = 'info' === level ? text : `[${level}] ${text}`;
    return this.log(LOG_KIND.NARRATION, line, undefined, actor, summary);
  }
  #pruneLog(): void {
    if (this.#log === undefined) return;
    trimLogRows(this.#log, this.#logMax);
    if (this.#harnessLog !== undefined) trimLogRows(this.#harnessLog, this.#logMax);
  }
  /**
   * Mirror the server's session.throttled state onto the HUD border. When throttled (tab
   * backgrounded or stale), the border turns amber so the developer knows actions are no-oping -
   * the same signal the agent already reads from result.session.throttled.
   */
  setThrottled(throttled: boolean): void {
    this.#root?.setAttribute(THROTTLED_ATTR, throttled ? '1' : '0');
    if (throttled && this.#actLine !== undefined) {
      this.#actLine.textContent =
        'Tab backgrounded - actions throttled. Bring tab to front or use `reticle drive`.';
    }
  }
  /** Fly the cursor to an element, play the action's effect, then pace for the human. */
  async beforeAct(refId: string, action: string, label: string): Promise<void> {
    const el = refs.resolve(refId);
    this.status(`${actionVerb(action)} ${label}`);
    this.#tip.act(`${actionVerb(action)} ${label}`);
    if (!(el instanceof HTMLElement)) {
      await pace(this.#paceMs);
      return;
    }
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    moveCursor(this.#cursor, cx, cy);
    ringAround(this.#ring, rect);
    await pace(this.#paceMs);
    rippleIfClick(this.#root, action, cx, cy);
  }
}
