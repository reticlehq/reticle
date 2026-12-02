/**
 * The browser HUD as the HUD of a realm with no page: the computer realm on macOS.
 *
 * The macOS HUD drew a window of its own: a round button with no settings, no exit and no way to
 * move it, and a second pointer and a second HUD when an agent also drove a page. Now the macOS
 * HUD is a transparent, full-screen window that shows this page, and this host joins the browser
 * HUD to the realm's messages. The viewport is the screen, so a screen point is a page point.
 *
 * In from the realm (one JSON object for each message, the protocol of `mac-hud.ts`):
 *   app    the application that is joined
 *   move   the pointer goes to x, y in `ms`
 *   glow   a ring round the window that the realm works in
 *   act    what the realm does now
 *   effect what that did, with `kind` ok | none | refused
 *   turn   whose turn it is, from the agent's yield
 *   hide   the pointer goes away;  open   the HUD opens
 * Out to the realm: `{ paused }`, `{ stopped: true }`, `{ done: true }`, and `{ pointer: [x, y] }`,
 * where the pointer is drawn after a move.
 */
import { HUMAN_DONE, HudCorner, HumanControlKind, SessionState } from '@reticlehq/core/page';
import { Presenter } from '../presenter/presenter.js';
import { moveCursor, ringAround, spawnRipple } from '../presenter/chrome/presenter-effects.js';
import type { ControlIntent } from '../presenter/presenter-config.js';

export interface NativeHud {
  /** One message from the realm. */
  receive(message: Record<string, unknown>): void;
  /** Report the HUD's box now: its window is only that big (see BOX_MARGIN). */
  reportBox(): void;
  /** Whether the HUD is at this point of the screen: the window takes the mouse only then. */
  hit(x: number, y: number): boolean;
  destroy(): void;
}

const Say = {
  APP: 'app',
  MOVE: 'move',
  GLOW: 'glow',
  ACT: 'act',
  EFFECT: 'effect',
  TURN: 'turn',
  /** The pointer goes away. */
  HIDE: 'hide',
  /** The HUD goes to this corner: the realm acts on a point under it. */
  CORNER: 'corner',
  /** The HUD opens, for a check and for a person who wants it open from the start. */
  OPEN: 'open',
  /** A push the page HUD draws, such as an agent's ask: `{ name, args }`. */
  PUSH: 'push',
} as const;
const EffectKind = { REFUSED: 'refused' } as const;

/**
 * The parts of the HUD a person sees and uses. The HUD's window is the box round them, not the
 * screen: a full-screen window that took the mouse over the HUD took it everywhere, and the realm
 * then read every point of the screen as covered, and refused each action.
 */
const HUD_PARTS = [
  '[data-reticle-dock]',
  '[data-reticle-chat-panel]',
  '[data-reticle-page-panel]',
  '[data-reticle-settings-panel]',
  '[data-reticle-report-panel]',
  '[data-reticle-account-menu]',
  '[data-reticle-workspace-menu]',
  '[data-reticle-rail]',
  // An agent's ask, at its pointer: the person answers it here, so the window takes the mouse.
  '[data-reticle-ask]',
].join(',');
/** Room round the HUD's parts for their shadows, their tooltips and a drag in progress. */
const BOX_MARGIN = 16;
/** The parts a separate pointer window draws, when there is one. */
const POINTER_PARTS = ['[data-reticle-cursor]', '[data-reticle-glow]', '[data-reticle-ring]'];

export interface NativeHudOptions {
  /**
   * A window beside the HUD draws the pointer and the glow (reticle-hud on macOS). The page then
   * draws neither: its window is only as big as the HUD.
   */
  pointerWindow?: boolean;
}
const WARN = 'warn';

const num = (value: unknown): number => ('number' === typeof value ? value : 0);
const str = (value: unknown): string => ('string' === typeof value ? value : '');

/** Mount the browser HUD for the screen. `post` sends one message back to the realm. */
export function mountNativeHud(
  post: (message: Record<string, unknown>) => void,
  options: NativeHudOptions = {},
): NativeHud {
  const presenter = new Presenter({
    onControl: (intent: ControlIntent) => {
      if (HumanControlKind.PAUSE === intent.kind) {
        post({ paused: true });
      } else if (HumanControlKind.RESUME === intent.kind) {
        post({ paused: false });
      } else if (HumanControlKind.END === intent.kind) {
        post({ stopped: true });
      } else if (HumanControlKind.MESSAGE === intent.kind && HUMAN_DONE === intent.text) {
        post({ done: true });
      } else if (HumanControlKind.ANSWER === intent.kind) {
        // The person answered an agent's ask: the realm gives it to the daemon as it came.
        post({ control: intent });
      }
    },
    // "Kill Reticle" in the settings: the realm leaves the application, as Stop did.
    onKill: () => post({ stopped: true }),
  });
  presenter.mount();
  if (true === options.pointerWindow) {
    for (const part of POINTER_PARTS) {
      const el = document.querySelector<HTMLElement>(part);
      if (el !== null) {
        el.style.display = 'none';
      }
    }
  }
  const cursor = (): HTMLElement | null => document.querySelector('[data-reticle-cursor]');
  const ring = (): HTMLElement | null => document.querySelector('[data-reticle-ring]');
  const overlay = (): HTMLElement | null => document.querySelector('[data-reticle-overlay]');

  const receive = (message: Record<string, unknown>): void => {
    switch (message['t']) {
      case Say.APP:
        presenter.sessionStart();
        presenter.setState(SessionState.ACTIVE);
        presenter.narrate(str(message['name']));
        return;
      case Say.MOVE: {
        const pointer = cursor();
        if (pointer !== null) {
          // The realm's glide time, so the pointer arrives when the realm acts.
          pointer.style.transitionDuration = `${String(num(message['ms']))}ms, 200ms`;
          moveCursor(pointer, num(message['x']), num(message['y']));
          // Where the pointer is drawn, read back from the element: a check reads it from here.
          const drawn = pointer.style.transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/);
          if (drawn !== null) {
            post({ pointer: [Number(drawn[1]), Number(drawn[2])] });
          }
        }
        return;
      }
      case Say.GLOW:
        ringAround(
          ring() ?? undefined,
          new DOMRect(num(message['x']), num(message['y']), num(message['w']), num(message['h'])),
        );
        return;
      case Say.ACT: {
        presenter.status(str(message['text']));
        presenter.narrate(str(message['text']));
        const pointer = cursor();
        const at = pointer?.style.transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/);
        if (at !== null && at !== undefined) {
          spawnRipple(overlay() ?? undefined, Number(at[1]), Number(at[2]));
        }
        return;
      }
      case Say.EFFECT:
        presenter.narrate(
          str(message['text']),
          EffectKind.REFUSED === message['kind'] ? WARN : undefined,
        );
        return;
      case Say.TURN:
        presenter.setState(
          str(message['state']) as SessionState,
          'string' === typeof message['text'] ? message['text'] : undefined,
          'string' === typeof message['tone'] ? (message['tone'] as never) : undefined,
        );
        return;
      case Say.HIDE:
        cursor()?.setAttribute('data-on', '0');
        return;
      case Say.CORNER:
        presenter.placeHud(undefined, str(message['corner']) as HudCorner);
        return;
      case Say.OPEN:
        document.querySelector<HTMLElement>('[data-reticle-fab]')?.click();
        return;
      case Say.PUSH: {
        const args = message['args'];
        if ('object' === typeof args && null !== args) {
          presenter.handlePush({
            name: str(message['name']),
            args: args as Record<string, unknown>,
          });
        }
        return;
      }
      default:
        return;
    }
  };

  let lastBox = '';
  const reportBox = (): void => {
    let box: DOMRect | undefined;
    for (const part of document.querySelectorAll<HTMLElement>(HUD_PARTS)) {
      const r = part.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        continue;
      }
      box =
        box === undefined
          ? r
          : new DOMRect(
              Math.min(box.left, r.left),
              Math.min(box.top, r.top),
              Math.max(box.right, r.right) - Math.min(box.left, r.left),
              Math.max(box.bottom, r.bottom) - Math.min(box.top, r.top),
            );
    }
    if (box === undefined) {
      return;
    }
    const at = [
      Math.floor(box.left - BOX_MARGIN),
      Math.floor(box.top - BOX_MARGIN),
      Math.ceil(box.width + 2 * BOX_MARGIN),
      Math.ceil(box.height + 2 * BOX_MARGIN),
    ];
    const key = at.join(',');
    if (key !== lastBox) {
      lastBox = key;
      post({ box: at });
    }
  };
  // The box changes when the HUD opens, closes, moves to a page or is dragged: report it then.
  let queued = false;
  const queueBox = (): void => {
    if (queued) {
      return;
    }
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      reportBox();
    });
  };
  const watch = new MutationObserver(queueBox);
  watch.observe(document.body, { attributes: true, childList: true, subtree: true });
  window.addEventListener('resize', queueBox);
  window.addEventListener('pointermove', queueBox, { passive: true });

  const hit = (x: number, y: number): boolean => {
    const at = document.elementFromPoint(x, y);
    return at !== null && at !== document.body && at !== document.documentElement;
  };

  return {
    receive,
    reportBox,
    hit,
    destroy: () => {
      watch.disconnect();
      window.removeEventListener('resize', queueBox);
      window.removeEventListener('pointermove', queueBox);
      presenter.destroy();
    },
  };
}
