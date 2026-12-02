/**
 * The control panel on a computer: the host that joins the panel (`../hud/hud.ts`) to a realm with
 * no page. The native shell (reticle-hud on macOS) shows this page in a window as big as the
 * panel's parts, so a click anywhere else goes to the application below. The viewport is the
 * screen, so a screen point is a page point.
 *
 * In from the realm (one JSON object for each message, the protocol of `mac-hud.ts`):
 *   app    the application that is joined
 *   move   the pointer goes to x, y in `ms`
 *   glow   a ring round the window that the realm works in
 *   act    what the realm does now: a step
 *   effect what that did, with `kind` ok | none | refused
 *   turn   whose turn it is, from the agent's yield
 *   push   a daemon push for the panel (an ask)
 *   event  one payload of the daemon's hook stream: a step, a verdict, an ask, a plan or a turn in
 *          ANY realm, so the one panel shows a browser's steps as well as the application's
 *   hide   the pointer goes away;  corner  move out of the realm's way;  open  open the panel
 * Out to the realm: `{ paused }`, `{ stopped: true }`, `{ done: true }`, `{ control }` for every other
 * control (an answer, a note, a hand back), `{ pointer: [x, y] }` and `{ box: [x, y, w, h] }`.
 */
import { HUMAN_DONE, HumanControlKind, ReticleCommand } from '@reticlehq/core/page';
import {
  moveCursor,
  pointerHtml,
  POINTER_CSS,
  ringAround,
  spawnRipple,
} from '../presenter/chrome/presenter-effects.js';
import { parseAskPush } from '../presenter/ask/ask-card.js';
import type { ControlIntent } from '../presenter/presenter-config.js';
import { trustedHtml } from '../dom/trusted-html.js';
import { Hud } from '../hud/hud.js';
import { HookRouter } from '../hud/hud-hook-events.js';
import { flowsFrom, impactViewFrom } from '../hud/hud-data.js';
import { HudPlace, isHudPlace } from '../hud/hud-root.js';
import { HUD_PART_ATTR, TURN_KIND } from '../hud/hud-views.js';
import { HudRealm, HudSession, StepRealm, StepResult, runSession } from '../hud/hud-state.js';

export interface NativeHud {
  /** One message from the realm. */
  receive(message: Record<string, unknown>): void;
  /** Report the panel's box now: its window is only that big (see BOX_MARGIN). */
  reportBox(): void;
  /** Whether the panel is at this point of the screen: the window takes the mouse only then. */
  hit(x: number, y: number): boolean;
  destroy(): void;
  /** The panel itself, for a test or a shell that adds to it. */
  readonly hud: Hud;
}

const Say = {
  APP: 'app',
  MOVE: 'move',
  GLOW: 'glow',
  ACT: 'act',
  EFFECT: 'effect',
  TURN: 'turn',
  PUSH: 'push',
  EVENT: 'event',
  /** What the agent said in a page, mirrored here: a step only while no stream is in. */
  NARRATE: 'narrate',
  HIDE: 'hide',
  CORNER: 'corner',
  OPEN: 'open',
} as const;

/** The realm's effect kinds, as a step's result. */
const EFFECT_RESULT: Record<string, StepResult> = {
  ok: StepResult.OK,
  none: StepResult.NONE,
  refused: StepResult.REFUSED,
};

/** A person's turn from a yield is an ask with no id: Done ends it. */
export const TURN_ASK_ID = 'turn';
export const TURN_ASK_KIND = TURN_KIND;
const TONE_ASK = 'ask';

/** Room round the panel's parts for their shadows and a drag in progress. */
const BOX_MARGIN = 16;
const POINTER_PARTS = ['[data-reticle-cursor]', '[data-reticle-ring]'];

export interface NativeHudOptions {
  /** A window beside the panel draws the pointer (reticle-hud on macOS): this page then draws none. */
  pointerWindow?: boolean;
  /** Where the person's settings live between runs. */
  storage?: { get(key: string): string | null; set(key: string, value: string): void };
  version?: string;
}

/** The owner of this realm's own steps until the stream names their agent. */
const LOCAL_RUN = 'this-application';

const num = (value: unknown): number => ('number' === typeof value ? value : 0);
const str = (value: unknown): string => ('string' === typeof value ? value : '');
const TRANSLATE = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/;

/** Mount the control panel for the screen. `post` sends one message back to the realm. */
export function mountNativeHud(
  post: (message: Record<string, unknown>) => void,
  options: NativeHudOptions = {},
): NativeHud {
  const emit = (intent: ControlIntent): void => {
    if (HumanControlKind.PAUSE === intent.kind) {
      post({ paused: true });
    } else if (HumanControlKind.RESUME === intent.kind) {
      post({ paused: false });
    } else if (HumanControlKind.END === intent.kind) {
      post({ stopped: true });
    } else if (HumanControlKind.MESSAGE === intent.kind && HUMAN_DONE === intent.text) {
      post({ done: true });
    } else {
      // The session of the run in front, so a panel that is not a session can name where it acts.
      const sessionId = runSession(hud.state);
      post({ control: intent, ...(sessionId === undefined ? {} : { sessionId }) });
    }
  };
  const hud = new Hud({
    realm: HudRealm.COMPUTER,
    place: HudPlace.CENTER,
    now: () => Date.now(),
    emit,
    stopReticle: () => post({ stopped: true }),
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  hud.mount();
  /**
   * Whose this realm's own steps are. The realm does not know its agent, so its steps start under
   * this placeholder; the stream's copy of one of them names the agent, and the run takes it.
   */
  let owner = LOCAL_RUN;
  /** The hook stream reached this panel: a page's steps come from it, not from narration. */
  let streamed = false;
  /** Which agent each stream event belongs to: two agents' runs never share one verdict. */
  const router = new HookRouter();
  // The pointer: drawn here only when no pointer window stands beside the panel.
  const effects = document.createElement('div');
  effects.setAttribute('data-reticle-overlay', '');
  effects.innerHTML = trustedHtml(
    `<style>${POINTER_CSS}</style><div data-reticle-cursor>${pointerHtml()}</div><div data-reticle-ring></div>`,
  );
  document.body.appendChild(effects);
  if (true === options.pointerWindow) {
    for (const part of POINTER_PARTS) {
      const el = effects.querySelector<HTMLElement>(part);
      if (el !== null) {
        el.style.display = 'none';
      }
    }
  }
  const cursor = (): HTMLElement | null => effects.querySelector('[data-reticle-cursor]');
  const ring = (): HTMLElement | null => effects.querySelector('[data-reticle-ring]');

  const receive = (message: Record<string, unknown>): void => {
    const now = Date.now();
    switch (message['t']) {
      case Say.APP:
        hud.dispatch({ type: 'app', name: str(message['name']), now }, owner);
        return;
      case Say.MOVE: {
        const pointer = cursor();
        if (pointer !== null) {
          // The realm's glide time, so the pointer arrives when the realm acts.
          pointer.style.transitionDuration = `${String(num(message['ms']))}ms, 200ms`;
          moveCursor(pointer, num(message['x']), num(message['y']));
          // Where the pointer is drawn, read back from the element: a check reads it from here.
          const drawn = pointer.style.transform.match(TRANSLATE);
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
        const app = hud.state.app;
        hud.dispatch(
          {
            type: 'step',
            text: str(message['text']),
            now,
            ...(app === undefined ? {} : { place: { realm: StepRealm.COMPUTER, where: app } }),
          },
          owner,
        );
        const at = cursor()?.style.transform.match(TRANSLATE);
        if (at !== null && at !== undefined) {
          spawnRipple(effects, Number(at[1]), Number(at[2]));
        }
        return;
      }
      case Say.EFFECT:
        hud.dispatch(
          {
            type: 'effect',
            text: str(message['text']),
            result: EFFECT_RESULT[str(message['kind'])] ?? StepResult.OK,
          },
          owner,
        );
        return;
      case Say.TURN:
        return turn(message, now);
      case Say.PUSH:
        return push(message);
      case Say.NARRATE:
        // What the agent said, mirrored from a page. Once the hook stream is in, a page's steps
        // come from there with their place; before it, this was the only line about them.
        if (!streamed) {
          hud.dispatch({ type: 'step', text: str(message['text']), now });
        }
        return;
      case Say.EVENT: {
        streamed = true;
        const routed = router.route(message['payload'], now);
        for (const event of routed.events) {
          // This realm says its own steps (`act`, with what each did); the stream's copy of them
          // would show each step twice. A step in another application, a browser or a terminal
          // comes only from the stream, so only this application's copy is left out.
          if (
            'step' === event.type &&
            StepRealm.COMPUTER === event.place?.realm &&
            event.place.where === hud.state.app
          ) {
            if (routed.key !== undefined && LOCAL_RUN === owner) {
              hud.dispatch({ type: 'owner', from: LOCAL_RUN, to: routed.key });
              owner = routed.key;
            }
            continue;
          }
          hud.dispatch(event, routed.key);
        }
        return;
      }
      case Say.HIDE:
        cursor()?.setAttribute('data-on', '0');
        return;
      case Say.CORNER: {
        const corner = str(message['corner']);
        if (isHudPlace(corner)) {
          hud.root?.setAttribute('data-place', corner);
        }
        return;
      }
      case Say.OPEN:
        hud.toggle(true);
        return;
      default:
        return;
    }
  };

  /** Whose turn it is. The person's turn (tone "ask") is an ask the panel shows, with Done. */
  const turn = (message: Record<string, unknown>, now: number): void => {
    const state = str(message['state']);
    if (TONE_ASK === message['tone']) {
      hud.dispatch({
        type: 'ask',
        ask: {
          askId: TURN_ASK_ID,
          question: str(message['text']),
          kind: TURN_ASK_KIND,
          options: [],
        },
      });
      return;
    }
    if (HudSession.PAUSED === state || HudSession.ACTIVE === state || HudSession.ENDED === state) {
      if (TURN_ASK_ID === hud.state.ask?.askId) {
        hud.dispatch({ type: 'ask', ask: undefined });
      }
      hud.dispatch({ type: 'session', state, now }, owner);
    }
  };

  /**
   * A daemon push the realm passes through: an ask the agent made of the person, the project's
   * impact (account, Harness, counts), or the saved flows: what the page HUD showed, now here.
   */
  const push = (message: Record<string, unknown>): void => {
    const args = message['args'];
    if ('object' !== typeof args || null === args) {
      return;
    }
    const a = args as Record<string, unknown>;
    if (ReticleCommand.IMPACT === message['name']) {
      const impact = impactViewFrom(a['snapshot']);
      if (impact !== undefined) {
        hud.dispatch({ type: 'impact', impact });
      }
      return;
    }
    if (ReticleCommand.FLOWS === message['name']) {
      hud.dispatch({ type: 'flows', flows: flowsFrom(a['flows']) });
      return;
    }
    if (ReticleCommand.ASK !== message['name']) {
      return;
    }
    const shown = parseAskPush(args as Record<string, unknown>);
    if (shown !== undefined) {
      hud.dispatch({
        type: 'ask',
        ask: {
          askId: shown.askId,
          question: shown.spec.question,
          kind: shown.spec.kind,
          options: shown.spec.options ?? [],
        },
      });
    }
  };

  let lastBox = '';
  const reportBox = (): void => {
    let box: DOMRect | undefined;
    for (const part of document.querySelectorAll<HTMLElement>(`[${HUD_PART_ATTR}]`)) {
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
  // The box changes when the panel opens, closes, grows or moves: report it then.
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
  const hit = (x: number, y: number): boolean => {
    const at = document.elementFromPoint(x, y);
    return at !== null && null !== at.closest(`[${HUD_PART_ATTR}]`);
  };
  return {
    receive,
    reportBox,
    hit,
    hud,
    destroy: () => {
      watch.disconnect();
      window.removeEventListener('resize', queueBox);
      hud.destroy();
      effects.remove();
    },
  };
}
