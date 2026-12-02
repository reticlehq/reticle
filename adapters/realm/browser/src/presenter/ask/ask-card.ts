import {
  AskKind,
  AskSpecSchema,
  HumanControlKind,
  SecretAnswer,
  type AskSpec,
} from '@reticlehq/core';

/**
 * The ask card: an agent's question drawn next to its pointer, answered where the person looks.
 *
 * Built from the design system's AskCard (HUD colours in every theme, saffron edge, 14px corners),
 * and kept apart from the presenter so the panel file does not grow. It speaks only two things: the
 * ASK push it draws, and the ANSWER control it emits. A secret is filled into the page by the host
 * (`fillSecret`) and never leaves it: the agent is told the field was filled, not what was typed.
 */
/** The kind of ask a card shows (`AskKind`), read by the capsule. */
const ASK_KIND_ATTR = 'data-reticle-ask-kind';

export const ASK_ATTR = 'data-reticle-ask';

/** What a card sends when it closes: an ANSWER control, the same shape the presenter emits. */
export interface ControlIntent {
  kind: HumanControlKind;
  text?: string;
  askId?: string;
  value?: string | string[];
  skipped?: boolean;
}

const TEXT = {
  KICKER: 'Needs you',
  KICKER_PRIVATE: 'Needs you · private',
  SEND: 'Send',
  FILL: 'Fill',
  DONE: 'Done',
  SKIP: 'Skip',
  ALLOW: 'Allow once',
  DENY: 'Deny',
  TYPE_IN_APP: 'Type it in the app, then press Done.',
  ALLOW_VALUE: 'allow',
  DENY_VALUE: 'deny',
} as const;

export const ASK_CSS: string = `
[data-reticle-overlay] [${ASK_ATTR}]{position:fixed;z-index:2147483646;width:340px;box-sizing:border-box;padding:12px;border-radius:var(--reticle-hud-radius-lg);background:var(--reticle-hud-ground);color:var(--reticle-hud-text);border:1px solid var(--reticle-hud-brand);box-shadow:0 24px 56px -16px rgba(0,0,0,.72);font:13px/1.45 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;display:flex;flex-direction:column;gap:10px;pointer-events:auto}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-kicker{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--reticle-hud-brand)}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-q{font-size:14px;font-weight:600;line-height:1.35}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-why{font-size:12px;color:var(--reticle-hud-text-muted)}
[data-reticle-overlay] [${ASK_ATTR}] input{height:34px;box-sizing:border-box;width:100%;padding:0 10px;border-radius:var(--reticle-hud-radius-md);border:1px solid var(--reticle-hud-border-strong);background:var(--reticle-hud-surface);color:var(--reticle-hud-text);font:inherit}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-opt{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:0 10px;border-radius:var(--reticle-hud-radius-md);border:1px solid var(--reticle-hud-border);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-opt[aria-pressed="true"]{border-color:var(--reticle-hud-brand);background:var(--reticle-hud-brand-soft)}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-key{margin-left:auto;font:500 11px/16px 'Geist Mono',ui-monospace,monospace;padding:0 5px;border-radius:4px;border:1px solid var(--reticle-hud-border-strong);color:var(--reticle-hud-text-muted)}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-foot{display:flex;gap:6px;justify-content:flex-end}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-btn{height:30px;padding:0 12px;border-radius:var(--reticle-hud-radius-md);border:1px solid var(--reticle-hud-border-strong);background:transparent;color:inherit;font:600 12.5px 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;cursor:pointer}
[data-reticle-overlay] [${ASK_ATTR}] .reticle-ask-btn[data-primary]{background:var(--reticle-hud-text);color:var(--reticle-hud-ground);border-color:var(--reticle-hud-text)}
[data-reticle-overlay] [${ASK_ATTR}] :focus-visible{outline:2px solid var(--reticle-hud-brand);outline-offset:2px}
${TAKEOVER_CSS}`;

/** A checked ask with the id its answer carries. */
export interface ShownAsk {
  askId: string;
  spec: AskSpec;
}

/** Narrow an ASK push. Undefined for anything that is not a valid ask: nothing is drawn then. */
export function parseAskPush(args: Record<string, unknown>): ShownAsk | undefined {
  const askId = args['askId'];
  if ('string' !== typeof askId || 0 === askId.length) {
    return undefined;
  }
  const parsed = AskSpecSchema.safeParse(args);
  return parsed.success ? { askId, spec: parsed.data } : undefined;
}

/** What a confirm ask answers: the panel sends the same values as the card. */
export const ConfirmValue = { ALLOW: TEXT.ALLOW_VALUE, DENY: TEXT.DENY_VALUE } as const;

/** The answer intents, one per way a card can close. Pure, so each is tested without a page. */
export const answerIntent = {
  value: (askId: string, value: string | string[]): ControlIntent => ({
    kind: HumanControlKind.ANSWER,
    askId,
    value,
  }),
  skipped: (askId: string): ControlIntent => ({
    kind: HumanControlKind.ANSWER,
    askId,
    skipped: true,
  }),
  /** A secret: only that it was filled (or typed by the person) travels, never the value. */
  secret: (askId: string, filled: boolean): ControlIntent => ({
    kind: HumanControlKind.ANSWER,
    askId,
    text: filled ? SecretAnswer.FILLED : SecretAnswer.TYPED,
  }),
};

export interface AskCardOptions {
  emit: (intent: ControlIntent) => void;
  /** Fill a field by ref with a value that must not leave the page. False when it could not. */
  fillSecret?: (target: string, value: string) => boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls !== undefined) {
    node.className = cls;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

/** The HUD telemetry name of each card button: `ask-btn.<key>`. Never the option's words. */
const AskBtn = {
  SKIP: 'skip',
  SEND: 'send',
  FILL: 'fill',
  DONE: 'done',
  DENY: 'deny',
  ALLOW: 'allow',
  OPTION: 'option',
} as const;
type AskBtn = (typeof AskBtn)[keyof typeof AskBtn];
const ASK_BTN_ATTR = 'data-reticle-ask-btn';

function button(label: string, key: AskBtn, primary = false): HTMLButtonElement {
  const b = el('button', 'reticle-ask-btn', label);
  b.type = 'button';
  b.setAttribute(ASK_BTN_ATTR, key);
  if (primary) {
    b.setAttribute('data-primary', '');
  }
  return b;
}

/** The HUD's dock, which the card must never sit under, with everything that floats above it. */
const HUD_DOCK_SELECTOR = '[data-reticle-dock]';

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Where the card goes: beside the agent's pointer when it shows, else above the bottom-right corner.
 * Never under the HUD: a yield opens the panel at the bottom right, and a card there had its question
 * cut off. It moves left of the HUD, or above it when there is no room to the left.
 */
export function cardPosition(
  pointer: { right: number; bottom: number; visible: boolean } | undefined,
  viewport: { width: number; height: number },
  size: { width: number; height: number },
  hud?: Box,
): { left: number; top: number } {
  const gap = 16;
  let left: number;
  let top: number;
  if (pointer === undefined || !pointer.visible) {
    left = viewport.width - size.width - gap;
    top = viewport.height - size.height - 72;
  } else {
    left = Math.min(Math.max(gap, pointer.right + 6), viewport.width - size.width - gap);
    top = Math.min(Math.max(gap, pointer.bottom + 6), viewport.height - size.height - gap);
  }
  const box = (l: number, t: number): Box => ({
    left: l,
    top: t,
    right: l + size.width,
    bottom: t + size.height,
  });
  if (hud === undefined || !overlaps(box(left, top), hud)) {
    return { left, top };
  }
  const leftOfHud = hud.left - size.width - gap;
  if (gap <= leftOfHud) {
    return { left: leftOfHud, top };
  }
  return { left, top: Math.max(gap, hud.top - size.height - gap) };
}

/** One ask at a time: a new ask replaces the card, an answer removes it. */
export class AskCard {
  readonly #options: AskCardOptions;
  #root: HTMLElement | undefined;
  #pointer: HTMLElement | undefined;
  #card: HTMLElement | undefined;
  /** Re-places the card when the HUD grows or opens under it after the card was placed. */
  #hudWatch: ResizeObserver | undefined;

  constructor(options: AskCardOptions) {
    this.#options = options;
  }

  mount(root: HTMLElement, pointer: HTMLElement | undefined): void {
    this.#root = root;
    this.#pointer = pointer;
  }

  /** The ask on screen now, for tests and for the presenter to know a person is being asked. */
  showing(): string | undefined {
    return this.#card?.getAttribute(ASK_ATTR) ?? undefined;
  }

  /** The question on the card now, for the run bar. */
  question(): string | undefined {
    return this.#card?.querySelector('.reticle-ask-q')?.textContent ?? undefined;
  }

  /** The kind of the ask on screen (`AskKind`), for the capsule's wording. */
  kind(): string | undefined {
    return this.#card?.getAttribute(ASK_KIND_ATTR) ?? undefined;
  }

  /** Bring the person's focus to the card: the run bar's Answer. */
  focus(): void {
    this.#card?.querySelector<HTMLElement>('input, button')?.focus();
  }

  show(args: Record<string, unknown>): void {
    const ask = parseAskPush(args);
    if (ask === undefined || this.#root === undefined) {
      return;
    }
    this.hide();
    const card = this.#build(ask);
    this.#root.appendChild(card);
    this.#card = card;
    this.#place(card);
    const dock = this.#root.querySelector(HUD_DOCK_SELECTOR);
    if (dock !== null && 'undefined' !== typeof ResizeObserver) {
      this.#hudWatch = new ResizeObserver(() => {
        this.#place(card);
      });
      this.#hudWatch.observe(dock);
    }
  }

  hide(): void {
    this.#hudWatch?.disconnect();
    this.#hudWatch = undefined;
    this.#card?.remove();
    this.#card = undefined;
  }

  #close(intent: ControlIntent): void {
    this.hide();
    this.#options.emit(intent);
  }

  #place(card: HTMLElement): void {
    const rect = this.#pointer?.getBoundingClientRect();
    // The computed opacity: the pointer is hidden by a stylesheet rule, so its inline style said
    // "visible" for a hidden pointer, and the card sat beside nothing at the top left.
    const shown = this.#pointer === undefined ? '0' : getComputedStyle(this.#pointer).opacity;
    const visible = rect !== undefined && 0 < rect.width && '0' !== shown;
    const at = cardPosition(
      rect === undefined ? undefined : { right: rect.right, bottom: rect.bottom, visible },
      { width: window.innerWidth, height: window.innerHeight },
      { width: card.offsetWidth || 340, height: card.offsetHeight || 220 },
      this.#hudBox(),
    );
    card.style.left = `${String(at.left)}px`;
    card.style.top = `${String(at.top)}px`;
  }

  /**
   * The box of the dock and everything inside it that shows. The panel and the promo cards are placed
   * above the dock (`bottom: 100%`), outside the dock's own box: measuring the dock alone let the card
   * sit under the open panel, and under a promo card that then took its clicks.
   */
  #hudBox(): Box | undefined {
    const dock = this.#root?.querySelector(HUD_DOCK_SELECTOR);
    if (null === dock || dock === undefined) {
      return undefined;
    }
    const boxes = [dock, ...dock.querySelectorAll('*')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => 0 < r.width && 0 < r.height);
    if (0 === boxes.length) {
      return undefined;
    }
    return {
      left: Math.min(...boxes.map((r) => r.left)),
      top: Math.min(...boxes.map((r) => r.top)),
      right: Math.max(...boxes.map((r) => r.right)),
      bottom: Math.max(...boxes.map((r) => r.bottom)),
    };
  }

  #build({ askId, spec }: ShownAsk): HTMLElement {
    const card = el('div');
    card.setAttribute(ASK_ATTR, askId);
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', spec.question);
    card.setAttribute(ASK_KIND_ATTR, spec.kind);
    card.append(
      el(
        'div',
        'reticle-ask-kicker',
        AskKind.SECRET === spec.kind ? TEXT.KICKER_PRIVATE : TEXT.KICKER,
      ),
    );
    card.append(el('div', 'reticle-ask-q', spec.question));
    if (spec.why !== undefined) {
      card.append(el('div', 'reticle-ask-why', spec.why));
    }
    const foot = el('div', 'reticle-ask-foot');
    const skip = button(TEXT.SKIP, AskBtn.SKIP);
    skip.addEventListener('click', () => this.#close(answerIntent.skipped(askId)));
    foot.append(skip);
    this.#body(card, foot, askId, spec);
    card.append(foot);
    card.addEventListener('keydown', (event) => {
      if ('Escape' === event.key) {
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      const n = Number(event.key);
      const options = card.querySelectorAll<HTMLButtonElement>('.reticle-ask-opt');
      if (
        Number.isInteger(n) &&
        1 <= n &&
        n <= options.length &&
        !(event.target instanceof HTMLInputElement)
      ) {
        options[n - 1]?.click();
        event.preventDefault();
      }
    });
    return card;
  }

  #body(card: HTMLElement, foot: HTMLElement, askId: string, spec: AskSpec): void {
    switch (spec.kind) {
      case AskKind.TEXT:
      case AskKind.SECRET: {
        const input = el('input');
        input.type = AskKind.SECRET === spec.kind ? 'password' : 'text';
        input.autocomplete = 'off';
        input.setAttribute('aria-label', spec.question);
        card.append(input);
        const secret = AskKind.SECRET === spec.kind;
        const send = button(
          secret ? TEXT.FILL : TEXT.SEND,
          secret ? AskBtn.FILL : AskBtn.SEND,
          true,
        );
        const submit = (): void => {
          if (!secret) {
            this.#close(answerIntent.value(askId, input.value));
            return;
          }
          const filled =
            spec.target !== undefined &&
            true === this.#options.fillSecret?.(spec.target, input.value);
          input.value = '';
          this.#close(answerIntent.secret(askId, filled));
        };
        send.addEventListener('click', submit);
        input.addEventListener('keydown', (event) => {
          if ('Enter' === event.key) {
            submit();
          }
        });
        if (secret && this.#options.fillSecret === undefined) {
          card.append(el('div', 'reticle-ask-why', TEXT.TYPE_IN_APP));
          const done = button(TEXT.DONE, AskBtn.DONE, true);
          done.addEventListener('click', () => this.#close(answerIntent.secret(askId, false)));
          foot.append(done);
          return;
        }
        foot.append(send);
        return;
      }
      case AskKind.CHOICE:
      case AskKind.MULTI: {
        const multi = AskKind.MULTI === spec.kind;
        const chosen = new Set<string>();
        (spec.options ?? []).forEach((label, i) => {
          const opt = el('button', 'reticle-ask-opt');
          opt.setAttribute(ASK_BTN_ATTR, AskBtn.OPTION);
          opt.type = 'button';
          opt.setAttribute('aria-pressed', 'false');
          opt.append(el('span', undefined, label), el('span', 'reticle-ask-key', String(i + 1)));
          opt.addEventListener('click', () => {
            if (!multi) {
              this.#close(answerIntent.value(askId, [label]));
              return;
            }
            if (chosen.has(label)) {
              chosen.delete(label);
            } else {
              chosen.add(label);
            }
            opt.setAttribute('aria-pressed', String(chosen.has(label)));
          });
          card.append(opt);
        });
        if (multi) {
          const done = button(TEXT.DONE, AskBtn.DONE, true);
          done.addEventListener('click', () => this.#close(answerIntent.value(askId, [...chosen])));
          foot.append(done);
        }
        return;
      }
      case AskKind.CONFIRM: {
        const deny = button(TEXT.DENY, AskBtn.DENY);
        deny.addEventListener('click', () =>
          this.#close(answerIntent.value(askId, TEXT.DENY_VALUE)),
        );
        const allow = button(TEXT.ALLOW, AskBtn.ALLOW, true);
        allow.addEventListener('click', () =>
          this.#close(answerIntent.value(askId, TEXT.ALLOW_VALUE)),
        );
        foot.append(deny, allow);
        return;
      }
    }
  }
}

/** The pointer tip lives beside the card; one import for the presenter. */
export { PointerTip, TIP_CSS } from './pointer-tip.js';
export { TakeoverCard } from './takeover-card.js';
import { TAKEOVER_CSS } from './takeover-card.js';
