/**
 * The control panel: one capsule, one panel and one first-run sheet, drawn from one state.
 *
 * Computer first. The host is the native shell on a computer (reticle-hud on macOS) or, as a
 * fallback, a page. A host turns what it hears into `HudEvent`s with `dispatch`, and gets the
 * person's controls back through `emit`, as the same `ControlIntent`s the page HUD always sent, so
 * the daemon needs nothing new to act on them.
 */
import { HUMAN_DONE, HumanControlKind } from '@reticlehq/core';
import { nativeSetInterval } from '@/timers/native/native-timers.js';
import { morphHtml } from '../presenter/chrome/presenter-morph.js';
import { trustedHtml } from '../dom/trusted-html.js';
import type { ControlIntent } from '../presenter/presenter-config.js';
import { PRESENTER_DESIGN_TOKENS_CSS } from '../presenter/presenter-design-tokens.js';
import { ConfirmValue, answerIntent } from '../presenter/ask/ask-card.js';
import { CapsuleAct, CapsuleMode, capsuleView } from './capsule.js';
import { HUD_CSS } from './hud-css.js';
import { HUD_ROOT_ATTR, type HudPlace } from './hud-root.js';
import {
  HudRealm,
  HudSession,
  HudTab,
  initialHudState,
  reduceHud,
  reduceKeyed,
  type HudEvent,
  type HudState,
} from './hud-state.js';
import {
  DEFAULT_HUD_SETTINGS,
  HUD_ACT_ATTR,
  HUD_TAB_ATTR,
  HUD_VALUE_ATTR,
  HudSetting,
  PANEL_WORDS,
  PanelAct,
  capsuleHtml,
  panelKeyLabel,
  panelHtml,
  showsWelcome,
  welcomeHtml,
  type HudSettings,
} from './hud-views.js';

export interface HudHost {
  realm: HudRealm;
  place: HudPlace;
  now(): number;
  /** The person's controls, to the daemon (through the realm or the page). */
  emit(intent: ControlIntent): void;
  /** Fill a secret into the field the ask names, without it leaving the host. A page can; a computer cannot yet. */
  fillSecret?(askId: string, value: string): boolean;
  /** Leave notes mode (a page). */
  notesDone?(): void;
  /** Stop Reticle on this machine (the settings row). */
  stopReticle?(): void;
  /** Put text on the clipboard (a run log, a prompt, a command). */
  copy?(text: string): void;
  /** The run as text, for Copy run log (a page). */
  runLog?(): string;
  /** Start pinning notes on the page. */
  notesStart?(): void;
  /** Hide the panel until the page reloads. */
  hide?(): void;
  /** Where the person's choices live between runs. Absent: they last for this HUD only. */
  storage?: { get(key: string): string | null; set(key: string, value: string): void };
  version?: string;
}

/** The Harness switch's words on the wire, as the page HUD sends them. */
const HARNESS_ON = 'on';
const HARNESS_OFF = 'off';
/** How often the clock ticks: the run time, "quiet", and how long a result shows. */
const TICK_MS = 1000;
/** How long "Stop" waits for its second click. */
const STOP_ARM_MS = 3000;
const SETTINGS_KEY = 'reticle.panel.settings';
const WELCOMED_KEY = 'reticle.panel.welcomed';
const STYLE_ATTR = 'data-reticle-panel-style';
const SLOT = {
  SHEET: 'rh-slot-sheet',
  PANEL: 'rh-slot-panel',
  CAPSULE: 'rh-slot-capsule',
} as const;
/** The digits that answer a choice ask, as on the card. */
const OPTION_KEYS = /^[1-9]$/;

function readSettings(host: HudHost): HudSettings {
  try {
    const raw = host.storage?.get(SETTINGS_KEY);
    const parsed: unknown = null === raw || raw === undefined ? undefined : JSON.parse(raw);
    if ('object' !== typeof parsed || null === parsed) {
      return { ...DEFAULT_HUD_SETTINGS };
    }
    const out = { ...DEFAULT_HUD_SETTINGS };
    for (const key of Object.values(HudSetting)) {
      const value = (parsed as Record<string, unknown>)[key];
      if ('boolean' === typeof value) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return { ...DEFAULT_HUD_SETTINGS };
  }
}

/**
 * Keep what the person types across a repaint: each form's text, the focus and the caret. A new
 * step changes the panel above the note box, and the morph then rebuilt the input, so a half-typed
 * note was lost. Returns the function that puts it back.
 */
function keepTyping(root: HTMLElement): () => void {
  const kept = new Map<string, { value: string; focused: boolean; caret: number | null }>();
  const active = root.ownerDocument.activeElement;
  for (const form of root.querySelectorAll<HTMLFormElement>('form[data-hud-form]')) {
    const input = form.querySelector('input');
    const key = form.getAttribute('data-hud-form');
    if (input !== null && key !== null && ('' !== input.value || input === active)) {
      kept.set(key, { value: input.value, focused: input === active, caret: input.selectionStart });
    }
  }
  return () => {
    for (const [key, at] of kept) {
      const input = root.querySelector<HTMLInputElement>(`form[data-hud-form="${key}"] input`);
      if (null === input) {
        continue;
      }
      input.value = at.value;
      if (at.focused) {
        input.focus();
        if (at.caret !== null) {
          input.setSelectionRange(at.caret, at.caret);
        }
      }
    }
  };
}

/** Whether the person is typing in this element: a field, a text area or editable text. */
function typingIn(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return true;
  }
  return target instanceof HTMLElement && target.isContentEditable;
}

export class Hud {
  readonly #host: HudHost;
  #state: HudState;
  #settings: HudSettings;
  #root: HTMLElement | undefined;
  #stopArmed = false;
  /** The options picked on the multi ask on screen. A new ask starts with none. */
  #chosen: string[] = [];
  #stopTick: (() => void) | undefined;
  #abort = new AbortController();

  constructor(host: HudHost) {
    this.#host = host;
    this.#state = initialHudState(host.realm, host.now());
    this.#settings = readSettings(host);
    try {
      if ('1' === host.storage?.get(WELCOMED_KEY)) {
        this.#state = reduceHud(this.#state, { type: 'welcomed' });
      }
    } catch {
      // storage is a convenience; the sheet shows again, nothing breaks
    }
  }

  get state(): HudState {
    return this.#state;
  }

  get settings(): HudSettings {
    return { ...this.#settings };
  }

  /** The root element, for a host that reports the HUD's box or hides parts of it. */
  get root(): HTMLElement | undefined {
    return this.#root;
  }

  mount(parent: HTMLElement = document.body): void {
    if (this.#root !== undefined) {
      return;
    }
    const doc = parent.ownerDocument;
    if (null === doc.head.querySelector(`[${STYLE_ATTR}]`)) {
      const style = doc.createElement('style');
      style.setAttribute(STYLE_ATTR, '');
      style.setAttribute('data-reticle-overlay', '');
      style.textContent = PRESENTER_DESIGN_TOKENS_CSS + HUD_CSS;
      doc.head.appendChild(style);
    }
    const root = doc.createElement('div');
    root.setAttribute('data-reticle-overlay', '');
    root.setAttribute(HUD_ROOT_ATTR, '');
    root.setAttribute('data-place', this.#host.place);
    root.innerHTML = trustedHtml(
      `<div class="rh-dock"><div class="${SLOT.SHEET}"></div><div class="${SLOT.PANEL}"></div><div class="${SLOT.CAPSULE}"></div></div>`,
    );
    parent.appendChild(root);
    this.#root = root;
    const signal = this.#abort.signal;
    root.addEventListener('click', (ev) => this.#onClick(ev), { signal });
    root.addEventListener('submit', (ev) => this.#onSubmit(ev), { signal });
    doc.addEventListener('keydown', (ev) => this.#onKey(ev), { signal });
    const stopClock = nativeSetInterval(
      () => this.dispatch({ type: 'tick', now: this.#host.now() }),
      TICK_MS,
    );
    signal.addEventListener('abort', stopClock);
    this.render();
  }

  destroy(): void {
    this.#abort.abort();
    this.#abort = new AbortController();
    this.#stopTick?.();
    this.#root?.remove();
    this.#root = undefined;
  }

  dispatch(event: HudEvent, key?: string): void {
    const next =
      key === undefined ? reduceHud(this.#state, event) : reduceKeyed(this.#state, key, event);
    if (next === this.#state) {
      return;
    }
    this.#state = next;
    this.render();
  }

  render(): void {
    const root = this.#root;
    if (root === undefined) {
      return;
    }
    const state = this.#state;
    root.toggleAttribute('data-reduce-motion', this.#settings.reduceMotion);
    const slot = (name: string): Element | null => root.querySelector(`.${name}`);
    const capsule = slot(SLOT.CAPSULE);
    if (capsule !== null) {
      const view = capsuleView(state);
      // The panel key, said where it works: in a page, at rest. A panel on the computer is never the
      // window in front, so a key there would not reach it.
      const hint =
        HudRealm.PAGE === this.#host.realm && CapsuleMode.REST === view.mode
          ? panelKeyLabel(navigator.platform)
          : undefined;
      morphHtml(capsule, capsuleHtml(view, state.panel.open, hint));
    }
    const panel = slot(SLOT.PANEL);
    const typed = keepTyping(root);
    if (panel !== null) {
      morphHtml(
        panel,
        state.panel.open
          ? panelHtml(state, {
              settings: this.#settings,
              canFill: this.#host.fillSecret !== undefined,
              stopArmed: this.#stopArmed,
              chosen: this.#chosen,
              ...(this.#host.version === undefined ? {} : { version: this.#host.version }),
            })
          : '',
      );
    }
    typed();
    const sheet = slot(SLOT.SHEET);
    if (sheet !== null) {
      morphHtml(sheet, showsWelcome(state) ? welcomeHtml() : '');
    }
  }

  /** Open or close the panel. Opening after a run ended goes to its result. */
  toggle(open = !this.#state.panel.open): void {
    const ended = HudSession.ENDED === this.#state.session && this.#state.run !== undefined;
    const tab = ended && open ? HudTab.ACTIVITY : undefined;
    this.dispatch({ type: 'panel', open, ...(tab === undefined ? {} : { tab }) });
  }

  #emit(intent: ControlIntent): void {
    this.#host.emit(intent);
  }

  #answer(intent: ControlIntent): void {
    this.#emit(intent);
    this.#chosen = [];
    this.dispatch({ type: 'ask', ask: undefined });
  }

  /** An option of a choice answers at once, as the card's does: `[label]`. On a multi it toggles. */
  #pick(index: number): void {
    const ask = this.#state.ask;
    const option = ask?.options[index];
    if (ask === undefined || option === undefined) {
      return;
    }
    if ('multi' !== ask.kind) {
      this.#answer(answerIntent.value(ask.askId, [option]));
      return;
    }
    this.#chosen = this.#chosen.includes(option)
      ? this.#chosen.filter((o) => o !== option)
      : [...this.#chosen, option];
    this.render();
  }

  #onClick(ev: Event): void {
    const target = ev.target instanceof Element ? ev.target.closest(`[${HUD_ACT_ATTR}]`) : null;
    if (null === target) {
      return;
    }
    const act = target.getAttribute(HUD_ACT_ATTR);
    const value = target.getAttribute(HUD_VALUE_ATTR);
    const ask = this.#state.ask;
    switch (act) {
      case CapsuleAct.PANEL:
        return this.toggle();
      case CapsuleAct.PAUSE:
        return this.#emit({ kind: HumanControlKind.PAUSE });
      case CapsuleAct.RESUME:
        return this.#emit({ kind: HumanControlKind.RESUME });
      case CapsuleAct.END:
        return this.#emit({ kind: HumanControlKind.END });
      case CapsuleAct.STOP_HARNESS:
        return this.#emit({ kind: HumanControlKind.HARNESS_STOP });
      case CapsuleAct.HAND_BACK:
        this.#emit({ kind: HumanControlKind.HANDBACK });
        return this.dispatch({ type: 'takeover', holding: false });
      case CapsuleAct.ANSWER:
      case CapsuleAct.FIX:
        this.dispatch({ type: 'panel', open: true, tab: HudTab.NOW });
        return this.#focus();
      case CapsuleAct.RESULT:
        return this.dispatch({ type: 'panel', open: true, tab: HudTab.ACTIVITY });
      case CapsuleAct.NOTES_DONE:
        this.#host.notesDone?.();
        return this.dispatch({ type: 'notes', count: undefined });
      case PanelAct.TAB: {
        const tab = target.getAttribute(HUD_TAB_ATTR);
        if (tab !== null && (Object.values(HudTab) as string[]).includes(tab)) {
          this.dispatch({ type: 'panel', open: true, tab: tab as HudTab });
        }
        return;
      }
      case PanelAct.ANSWER_OPTION:
        return this.#pick(Number(value));
      case PanelAct.ANSWER_MULTI:
        if (ask !== undefined && 0 < this.#chosen.length) {
          this.#answer(answerIntent.value(ask.askId, [...this.#chosen]));
        }
        return;
      case PanelAct.ALLOW:
        return void (ask && this.#answer(answerIntent.value(ask.askId, ConfirmValue.ALLOW)));
      case PanelAct.SKIP: {
        if (ask === undefined) {
          return;
        }
        const confirm = 'confirm' === ask.kind;
        return this.#answer(
          confirm
            ? answerIntent.value(ask.askId, ConfirmValue.DENY)
            : answerIntent.skipped(ask.askId),
        );
      }
      case PanelAct.TURN_DONE:
        this.#emit({ kind: HumanControlKind.MESSAGE, text: HUMAN_DONE });
        return this.dispatch({ type: 'ask', ask: undefined });
      case PanelAct.SECRET_TYPED:
        return void (ask && this.#answer(answerIntent.secret(ask.askId, false)));
      case PanelAct.REPLAY: {
        const flow = this.#state.flows[Number(value)];
        if (flow !== undefined) {
          this.#emit({ kind: HumanControlKind.REPLAY, text: flow.name });
        }
        return;
      }
      case PanelAct.SIGN_IN:
        return this.#emit({ kind: HumanControlKind.SIGNIN });
      case PanelAct.HARNESS_TOGGLE: {
        const harness = this.#state.impact?.harness;
        if (harness === undefined || !harness.entitled) {
          return;
        }
        const enabled = !harness.enabled;
        this.#emit({ kind: HumanControlKind.HARNESS, text: enabled ? HARNESS_ON : HARNESS_OFF });
        return this.dispatch({ type: 'harnessAllowed', enabled });
      }
      case PanelAct.HARNESS_RUN:
        return this.#emit({ kind: HumanControlKind.HARNESS_RUN });
      case PanelAct.SETTING:
        return this.#toggleSetting(value);
      case PanelAct.COPY_LOG:
        return this.#host.copy?.(this.#host.runLog?.() ?? '');
      case PanelAct.COPY_PROMPT:
        return this.#host.copy?.(PANEL_WORDS.PROMPT(location.href));
      case PanelAct.COPY_SIGNOUT:
        return this.#host.copy?.(PANEL_WORDS.SIGN_OUT_COMMAND);
      case PanelAct.NOTES_START:
        this.#host.notesStart?.();
        return this.dispatch({ type: 'notes', count: 0 });
      case PanelAct.HIDE:
        return this.#host.hide?.();
      case PanelAct.STOP_RETICLE:
        return this.#stop();
      case PanelAct.WELCOMED:
        try {
          this.#host.storage?.set(WELCOMED_KEY, '1');
        } catch {
          // shows again next time; nothing else depends on it
        }
        return this.dispatch({ type: 'welcomed' });
      default:
        return;
    }
  }

  #onSubmit(ev: Event): void {
    const form = ev.target instanceof HTMLFormElement ? ev.target : null;
    if (null === form) {
      return;
    }
    ev.preventDefault();
    const input = form.querySelector('input');
    const text = input?.value.trim() ?? '';
    const kind = form.getAttribute('data-hud-form');
    const ask = this.#state.ask;
    if ('' === text) {
      return;
    }
    if (PanelAct.SEND_NOTE === kind) {
      this.#emit({ kind: HumanControlKind.MESSAGE, text });
      this.dispatch({ type: 'note', text });
    } else if (PanelAct.ANSWER_TEXT === kind && ask !== undefined) {
      this.#answer(answerIntent.value(ask.askId, text));
    } else if (PanelAct.ANSWER_SECRET === kind && ask !== undefined) {
      const filled = this.#host.fillSecret?.(ask.askId, text) ?? false;
      this.#answer(answerIntent.secret(ask.askId, filled));
    }
    if (input !== null) {
      input.value = '';
    }
  }

  #onKey(ev: KeyboardEvent): void {
    // ⌥R (Alt+R off a Mac) opens and closes the panel in a page. By the key's place, not its letter:
    // Option+R types "®" on a Mac. Never in a field: there the person is typing.
    if (
      HudRealm.PAGE === this.#host.realm &&
      ev.altKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      'KeyR' === ev.code &&
      !typingIn(ev.target)
    ) {
      ev.preventDefault();
      this.toggle();
      return;
    }
    if ('Escape' === ev.key && this.#state.panel.open) {
      this.toggle(false);
      return;
    }
    const ask = this.#state.ask;
    const typing = ev.target instanceof HTMLInputElement;
    if (this.#state.panel.open && ask !== undefined && !typing && OPTION_KEYS.test(ev.key)) {
      this.#pick(Number(ev.key) - 1);
    }
  }

  /** Bring the person to the first thing to answer in the panel. */
  #focus(): void {
    this.#root?.querySelector<HTMLElement>('.rh-ask input, .rh-ask button, .rh-box input')?.focus();
  }

  #toggleSetting(key: string | null): void {
    if (null === key || !(Object.values(HudSetting) as string[]).includes(key)) {
      return;
    }
    const setting = key as HudSetting;
    this.#settings = { ...this.#settings, [setting]: !this.#settings[setting] };
    try {
      this.#host.storage?.set(SETTINGS_KEY, JSON.stringify(this.#settings));
    } catch {
      // the choice lasts for this HUD; storage is a convenience
    }
    this.render();
  }

  #stop(): void {
    if (this.#stopArmed) {
      this.#stopArmed = false;
      this.#host.stopReticle?.();
      this.render();
      return;
    }
    this.#stopArmed = true;
    this.render();
    const started = this.#host.now();
    this.#stopTick = nativeSetInterval(() => {
      if (this.#host.now() - started >= STOP_ARM_MS) {
        this.#stopTick?.();
        this.#stopArmed = false;
        this.render();
      }
    }, TICK_MS);
  }
}
