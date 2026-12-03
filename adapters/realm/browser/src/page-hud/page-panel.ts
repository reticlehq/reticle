/**
 * The control panel of a page: the same panel as the computer's (`../hud/hud.ts`), fed from what
 * the page already hears.
 *
 * The page showed the new run bar over the old panel, and while a run was on, the old dock that held
 * Settings, Flows and Notes was hidden, so a person could reach none of them during a run. Now the
 * page draws one panel, as the computer does. The page keeps its own effects (the pointer, the
 * ring, the glow, the tip): the Presenter draws them and tells this panel what happens.
 *
 * In: the Presenter's calls (a run starts or ends, a step and what it did, what the agent said) and
 * the daemon's pushes to the tab (state, ask, plan, impact, flows). Out: the person's controls, as
 * the same `ControlIntent`s the page always sent, so the daemon needs nothing new.
 */
import { ReticleCommand, SessionState } from '@reticlehq/core';
import { parseAskPush } from '../presenter/ask/ask-card.js';
import type { ControlIntent } from '../presenter/presenter-config.js';
import { Hud } from '../hud/hud.js';
import { flowsFrom, impactViewFrom } from '../hud/hud-data.js';
import { HudPlace } from '../hud/hud-root.js';
import { TURN_KIND } from '../hud/hud-views.js';
import {
  HudRealm,
  HudSession,
  StepRealm,
  type HudSession as HudSessionValue,
  type StepResult,
} from '../hud/hud-state.js';
import { parseImpactSnapshot } from '../presenter/chrome/presenter-report-copy.js';

export interface PagePanelOptions {
  /** The person's controls, to the daemon over the page's transport. */
  emit(intent: ControlIntent): void;
  /** Type a secret into the field `target` names, in this page. True when it was filled. */
  fillSecret?(target: string, value: string): boolean;
  /** Leave notes mode. */
  notesDone?(): void;
  /** Take Reticle off this page (the Settings row). */
  stopReticle?(): void;
  version?: string;
  now?: () => number;
  /** Put text on the clipboard. */
  copy?(text: string): void;
  /** The run as text, for Copy run log. */
  runLog?(): string;
  /** Start pinning notes on the page. */
  notesStart?(): void;
  /** Hide the panel until the page reloads. */
  hide?(): void;
}

/** A step on the panel, and the way to say what it did once the action is over. */
export interface PageStep {
  result(result: StepResult): void;
}

/** A person's turn from a yield: an ask with no id of its own, which Done ends. */
const TURN_ASK_ID = 'turn';
const TONE_ASK = 'ask';

const SESSION: Record<SessionState, HudSessionValue> = {
  [SessionState.ACTIVE]: HudSession.ACTIVE,
  [SessionState.PAUSED]: HudSession.PAUSED,
  [SessionState.ENDED]: HudSession.ENDED,
};

/** The page's storage, for the person's panel settings. A page that refuses it keeps them for now. */
const pageStorage = {
  get: (key: string): string | null => localStorage.getItem(key),
  set: (key: string, value: string): void => localStorage.setItem(key, value),
};

export class PagePanel {
  readonly hud: Hud;
  readonly #options: PagePanelOptions;
  readonly #now: () => number;
  /** The field each secret ask names, so the value is typed here and never leaves the page. */
  readonly #secretTargets = new Map<string, string>();

  constructor(options: PagePanelOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.hud = new Hud({
      realm: HudRealm.PAGE,
      place: HudPlace.RIGHT,
      now: this.#now,
      emit: (intent) => options.emit(intent),
      fillSecret: (askId, value) => this.#fill(askId, value),
      notesDone: () => options.notesDone?.(),
      stopReticle: () => options.stopReticle?.(),
      copy: (text) => options.copy?.(text),
      runLog: () => options.runLog?.() ?? '',
      notesStart: () => options.notesStart?.(),
      hide: () => options.hide?.(),
      ...(options.version === undefined ? {} : { version: options.version }),
      storage: pageStorage,
    });
  }

  mount(parent: HTMLElement): void {
    this.hud.mount(parent);
  }

  destroy(): void {
    this.hud.destroy();
  }

  /** A run starts, or starts again after it ended. */
  start(): void {
    this.hud.dispatch({ type: 'unreachable', at: undefined });
    this.hud.dispatch({ type: 'session', state: HudSession.ACTIVE, now: this.#now() });
  }

  end(): void {
    this.hud.dispatch({ type: 'session', state: HudSession.ENDED, now: this.#now() });
  }

  /** One step of the agent in this page, where it happens. */
  step(text: string, why?: string): PageStep {
    this.hud.dispatch({
      type: 'step',
      text,
      ...(why === undefined ? {} : { why }),
      now: this.#now(),
      place: { realm: StepRealm.BROWSER, where: location.host + location.pathname },
    });
    return {
      result: (result) => this.hud.dispatch({ type: 'effect', text, result }),
    };
  }

  /** The session state the daemon pushes. A person's turn ("ask" tone) is an ask with Done. */
  setState(state: SessionState, text?: string, tone?: string): void {
    if (TONE_ASK === tone) {
      this.hud.dispatch({
        type: 'ask',
        ask: { askId: TURN_ASK_ID, question: text ?? '', kind: TURN_KIND, options: [] },
      });
      return;
    }
    if (TURN_ASK_ID === this.hud.state.ask?.askId) {
      this.hud.dispatch({ type: 'ask', ask: undefined });
    }
    this.hud.dispatch({ type: 'session', state: SESSION[state], now: this.#now() });
  }

  /** A daemon push to the tab that the panel shows: an ask, the agent's plan, impact, flows. */
  push(command: { name: string; args: Record<string, unknown> }): void {
    const a = command.args;
    switch (command.name) {
      case ReticleCommand.ASK:
        return this.#ask(a);
      case ReticleCommand.AGENT_PLAN: {
        const steps = a['steps'];
        if (Array.isArray(steps) && steps.every((s) => 'string' === typeof s)) {
          this.hud.dispatch({ type: 'plan', steps, now: this.#now() });
        }
        return;
      }
      case ReticleCommand.FLOWS:
        return this.hud.dispatch({ type: 'flows', flows: flowsFrom(a['flows']) });
      case ReticleCommand.IMPACT: {
        const impact = impactViewFrom(a['snapshot']);
        if (impact !== undefined) {
          this.hud.dispatch({ type: 'impact', impact });
        }
        // Reticle's own agent drives this page: the capsule says so, with its own Stop.
        const driving = parseImpactSnapshot(a['snapshot'])?.harnessDrive !== undefined;
        this.hud.dispatch({ type: 'harness', driving, now: this.#now() });
        return;
      }
      default:
        return;
    }
  }

  /** The page cannot reach Reticle: the capsule names where it tried. */
  unreachable(at: string | undefined): void {
    this.hud.dispatch({ type: 'unreachable', at });
  }

  /** A panel on the computer shows this run: this one steps aside, and the page keeps its pointer. */
  stepAside(on: boolean): void {
    this.hud.root?.toggleAttribute('hidden', on);
  }

  /** The agent drives Reticle's own browser (a lease), not this tab: the capsule says where. */
  agentAway(on: boolean): void {
    this.hud.dispatch({ type: 'elsewhere', on });
  }

  /** Notes mode, with the count of pinned notes; undefined leaves it. */
  notes(count: number | undefined): void {
    this.hud.dispatch({ type: 'notes', count });
  }

  /** The page blurs private data for a recording. */
  recording(on: boolean): void {
    this.hud.dispatch({ type: 'recording', on });
  }

  #ask(args: Record<string, unknown>): void {
    const shown = parseAskPush(args);
    if (shown === undefined) {
      return;
    }
    const target = shown.spec.target;
    if (target !== undefined) {
      this.#secretTargets.set(shown.askId, target);
    }
    this.hud.dispatch({
      type: 'ask',
      ask: {
        askId: shown.askId,
        question: shown.spec.question,
        kind: shown.spec.kind,
        options: shown.spec.options ?? [],
      },
    });
  }

  #fill(askId: string, value: string): boolean {
    const target = this.#secretTargets.get(askId);
    this.#secretTargets.delete(askId);
    if (target === undefined || this.#options.fillSecret === undefined) {
      return false;
    }
    return this.#options.fillSecret(target, value);
  }
}
