/**
 * What a page shows of a run: the Presenter's effects on the page (the pointer, the ring, the glow,
 * the pointer tip, Spotlight, the notes) and one control panel, the same as the computer's.
 *
 * The SDK (`reticle.ts`) calls this as it called the Presenter, with the same names, so it did not
 * change. Each call goes to the Presenter for the effects and to the panel for what the person
 * reads. The Presenter's own panel, toolbar and run bar are no longer shown: while a run was on,
 * they hid the page's Settings, Flows and Notes.
 */
import {
  HudVisibility,
  HumanControlKind,
  isPresenterTone,
  isSessionState,
  NARRATION_ELSEWHERE,
  NARRATION_HERE,
  NARRATION_WHY,
  ReticleCommand,
  type HudCorner,
  type PresenterMode,
  type PresenterTone,
  type SessionState,
} from '@reticlehq/core';
import type { Annotator } from '@/review/annotator.js';
import { fillSecret } from '@/actions/value-input.js';
import { refs } from '@/dom/addressing/refs.js';
import { Presenter } from '../presenter/presenter.js';
import type { ControlIntent, PresenterOptions } from '../presenter/presenter-config.js';
import type { LogHandle } from '../presenter/chrome/presenter-log.js';
import {
  LOG_KIND,
  LOG_RESULT,
  type LogActor,
  type LogKind,
  type LogResult,
} from '../presenter/chrome/log-kinds.js';
import { isHudPlace } from '../hud/hud-root.js';
import { StepResult } from '../hud/hud-state.js';
import { reachedFor } from '../presenter/ask/run-bar.js';
import { PagePanel, type PageStep } from './page-panel.js';
import { installPanelTelemetry } from './page-telemetry.js';

/** The old shell's root. It stays in the page for the parts the effects still read, unseen. */
// The old dock and the old ask card: the panel shows both now. The takeover card's "You have the
// controls" is the capsule's now too. Its first question ("Keep going / Pause agent") still shows
// at the person's cursor, clear of the panel.
const OLD_SHELL_CSS =
  '[data-reticle-overlay] :is([data-reticle-dock],[data-reticle-ask]:not([data-reticle-takeover]),[data-reticle-takeover][data-tone="you"]){display:none!important}';
const STYLE_ATTR = 'data-reticle-page-host-style';

/** What a finished action was, as a step's result on the panel. */
const STEP_RESULT: Record<LogResult, StepResult> = {
  [LOG_RESULT.PASS]: StepResult.OK,
  [LOG_RESULT.FAIL]: StepResult.REFUSED,
};

/** The pushes only the panel shows. The Presenter's own card and board for them are not drawn. */
const PANEL_ONLY = new Set<string>([
  ReticleCommand.ASK,
  ReticleCommand.AGENT_PLAN,
  ReticleCommand.PLAN,
]);

export class PageHost {
  readonly #presenter: Presenter;
  readonly #panel: PagePanel;
  /** The page's note pins: the capsule counts them. */
  #annotator: Annotator | undefined;
  /** Why the next step: the agent says it just before the action, and the step shows it. */
  #why: string | undefined;

  readonly #onControl: PresenterOptions['onControl'];
  readonly #onHudUse: PresenterOptions['onHudUse'];
  #stopTelemetry: (() => void) | undefined;

  constructor(options: PresenterOptions) {
    this.#onControl = options.onControl;
    // The Presenter's controls pass here first: a person's takeover shows on the panel.
    // The panel reports its own use (page-telemetry.ts). The old shell is not shown, and its
    // reporter would count views of a panel nobody sees.
    const { onHudUse, ...rest } = options;
    this.#onHudUse = onHudUse;
    this.#presenter = new Presenter({
      ...rest,
      onControl: (intent) => this.control(intent),
      view: () => this.view(),
      // The tip goes where it covers none of the panel.
      avoid: () => {
        const dock = this.#panel.hud.root?.querySelector('.rh-dock');
        return null === dock || undefined === dock ? [] : [dock.getBoundingClientRect()];
      },
    });
    this.#panel = new PagePanel({
      emit: (intent) => {
        // The capsule's Hand back: the page's takeover card must forget the takeover too, or it
        // would ignore the person's next click.
        if (HumanControlKind.HANDBACK === intent.kind) {
          this.#presenter.releaseTakeover();
        }
        options.onControl?.(intent);
      },
      fillSecret: (target, value) => fillSecret((r) => refs.resolve(r), target, value),
      notesDone: () => this.#presenter.notesMode(false),
      stopReticle: () => options.onKill?.(),
      copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
      runLog: () => JSON.stringify(this.#presenter.runState(), null, 2),
      notesStart: () => this.#presenter.notesMode(true),
      hide: () => void this.placeHud(HudVisibility.HIDDEN, undefined),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }

  /** A control the page sends for the person. A takeover and a hand back show on the panel. */
  control(intent: ControlIntent): void {
    if (HumanControlKind.TAKEOVER === intent.kind) {
      this.#panel.hud.dispatch({ type: 'takeover', holding: true });
    } else if (HumanControlKind.HANDBACK === intent.kind) {
      this.#panel.hud.dispatch({ type: 'takeover', holding: false });
    }
    this.#onControl?.(intent);
  }

  /** What the person turned on in the panel's Settings, for the page's own parts. */
  view(): { pointerTip: boolean; spotlight: boolean; sponsored: boolean } {
    const s = this.#panel.hud.settings;
    return { pointerTip: s.pointerTip, spotlight: s.spotlight, sponsored: s.sponsored };
  }

  /** The panel, for a test. */
  get panel(): PagePanel {
    return this.#panel;
  }

  get sessionActive(): boolean {
    return this.#presenter.sessionActive;
  }

  get mode(): PresenterMode {
    return this.#presenter.mode;
  }

  mount(): void {
    if ('undefined' === typeof document) {
      return;
    }
    this.#presenter.mount();
    if (null === document.head.querySelector(`[${STYLE_ATTR}]`)) {
      const style = document.createElement('style');
      style.setAttribute(STYLE_ATTR, '');
      style.setAttribute('data-reticle-overlay', '');
      style.textContent = OLD_SHELL_CSS;
      document.head.appendChild(style);
    }
    this.#panel.mount(document.body);
    const root = this.#panel.hud.root;
    if (this.#onHudUse !== undefined && root !== undefined) {
      this.#stopTelemetry = installPanelTelemetry(root, this.#onHudUse);
    }
  }

  destroy(): void {
    this.#stopTelemetry?.();
    this.#presenter.destroy();
    this.#panel.destroy();
    document.head.querySelector(`[${STYLE_ATTR}]`)?.remove();
  }

  showSdkVersion(version: string | undefined): void {
    this.#presenter.showSdkVersion(version);
  }

  sessionStart(): void {
    this.#presenter.sessionStart();
    this.#panel.start();
  }

  sessionEnd(): void {
    this.#presenter.sessionEnd();
    this.#panel.end();
  }

  setState(state: SessionState, text?: string, tone?: PresenterTone): void {
    this.#presenter.setState(state, text, tone);
    this.#panel.setState(state, text, tone);
  }

  handlePush(command: { name: string; args: Record<string, unknown> }): void {
    if (!PANEL_ONLY.has(command.name)) {
      this.#presenter.handlePush(command);
    }
    // The daemon's echo of the session state (a pause, a resume, an end): the panel follows it.
    if (ReticleCommand.PRESENTER === command.name) {
      const { state, text, tone } = command.args;
      if (isSessionState(state)) {
        this.#panel.setState(
          state,
          'string' === typeof text && 0 < text.length ? text : undefined,
          isPresenterTone(tone) ? tone : undefined,
        );
      }
      return;
    }
    this.#panel.push(command);
  }

  showUnreachable(url: string, attempts: number): void {
    this.#presenter.showUnreachable(url, attempts);
    if (!this.#presenter.sessionActive) {
      this.#panel.unreachable(reachedFor(url));
    }
  }

  setElsewhere(elsewhere: unknown): void {
    this.#presenter.setElsewhere(elsewhere);
    if ('boolean' === typeof elsewhere) {
      this.#panel.stepAside(elsewhere);
    }
  }

  setSharedDriver(shared: unknown): void {
    this.#presenter.setSharedDriver(shared);
    if ('boolean' === typeof shared) {
      this.#panel.hud.dispatch({ type: 'sharedDriver', on: shared });
    }
  }

  placeHud(visibility: HudVisibility | undefined, corner: HudCorner | undefined): string[] {
    const placed = this.#presenter.placeHud(visibility, corner);
    const root = this.#panel.hud.root;
    if (placed.includes(HudVisibility.REMOVED)) {
      this.#panel.destroy();
    } else if (root !== undefined) {
      if (placed.includes(HudVisibility.HIDDEN)) {
        root.setAttribute('hidden', '');
      }
      if (placed.includes(HudVisibility.SHOWN)) {
        root.removeAttribute('hidden');
      }
      if (corner !== undefined && isHudPlace(corner)) {
        root.setAttribute('data-place', corner);
      }
    }
    return placed;
  }

  log(
    kind: LogKind,
    text: string,
    result?: LogResult,
    actor?: LogActor,
    summary = false,
  ): LogHandle | undefined {
    const handle = this.#presenter.log(kind, text, result, actor, summary);
    // A pinned note logs a row: the capsule's count follows it.
    if (
      LOG_KIND.HUMAN === kind &&
      this.#annotator !== undefined &&
      this.#panel.hud.state.notes !== undefined
    ) {
      this.#panel.notes(this.#annotator.markCount);
    }
    const step = LOG_KIND.HUMAN === kind ? undefined : this.#panel.step(text.trim(), this.#why);
    this.#why = undefined;
    if (step !== undefined && result !== undefined) {
      step.result(STEP_RESULT[result]);
    }
    return this.#both(handle, step);
  }

  narrate(
    text: string,
    level?: string,
    actor?: LogActor,
    summary?: boolean,
  ): LogHandle | undefined {
    const handle = this.#presenter.narrate(text, level, actor, summary);
    // Where the agent works: Reticle's own browser, or back in this tab. Not a step.
    if (NARRATION_ELSEWHERE === level || NARRATION_HERE === level) {
      this.#panel.agentAway(NARRATION_ELSEWHERE === level);
      return handle;
    }
    // A reason is not a step of its own: it goes under the step it is for.
    if (NARRATION_WHY === level) {
      this.#why = text;
      return handle;
    }
    return this.#both(handle, this.#panel.step(text));
  }

  bindAnnotator(annotator: Annotator): void {
    this.#annotator = annotator;
    this.#presenter.bindAnnotator(annotator);
  }

  refilterFlows(): void {
    this.#presenter.refilterFlows();
  }

  scheduleIdle(): void {
    this.#presenter.scheduleIdle();
  }

  setIdleEndMs(ms: number): void {
    this.#presenter.setIdleEndMs(ms);
  }

  setMode(mode: PresenterMode): void {
    this.#presenter.setMode(mode);
  }

  status(text: string): void {
    this.#presenter.status(text);
  }

  beforeAct(refId: string, action: string, label: string): Promise<void> {
    return this.#presenter.beforeAct(refId, action, label);
  }

  #both(handle: LogHandle | undefined, step: PageStep | undefined): LogHandle | undefined {
    if (handle === undefined && step === undefined) {
      return undefined;
    }
    return {
      result: (r: LogResult) => {
        handle?.result(r);
        step?.result(STEP_RESULT[r]);
      },
    };
  }
}
