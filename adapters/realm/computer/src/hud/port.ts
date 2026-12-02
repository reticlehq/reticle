/**
 * What the person at the machine sees of the realm: a pointer of the realm's own, and a small
 * window that says what the realm does and what that did. The port has no window in it: the
 * macOS one starts a program that draws, and a test gives a list.
 */
import type { HumanControlData } from '@reticlehq/core';

export const HudEffect = { OK: 'ok', NONE: 'none', REFUSED: 'refused' } as const;
export type HudEffect = (typeof HudEffect)[keyof typeof HudEffect];

export interface HudPort {
  /** The application that is joined. */
  app(name: string): void;
  /**
   * The pointer goes to this point of the screen: the middle of the element to act on. A promise
   * ends when the pointer is there, and the realm acts then, as a hand clicks when it arrives.
   */
  move(x: number, y: number): void | Promise<void>;
  /** A glow round the window the realm works in: x, y, width, height on the screen. */
  glow(frame: readonly [number, number, number, number]): void;
  /** What the realm does now, in a few words. */
  act(text: string): void;
  /** What that did. */
  effect(text: string, kind: HudEffect): void;
  /** The person pressed "Pause" in the window. The realm then does no action. */
  paused(): boolean;
  /** The person pressed "Stop" in the window. The realm does no action after it, and leaves. */
  stopped(): boolean;
  close(): void;
  /**
   * Whose turn it is, from the agent's `yield`: tone "ask" is the person's turn, with the question
   * in `text`. Absent: this HUD shows no turn.
   */
  turn?(turn: HudTurn): void;
  /**
   * Calls `listener` with what the person pressed: Pause, Resume, End, or "Done" at the end of
   * their turn (a message with `HUMAN_DONE`). The daemon gives Pause, Resume and End to the pages
   * whose HUD this one stands for.
   */
  onControl?(listener: (control: HumanControlData, sessionId?: string) => void): void;
  /**
   * A push the page HUD draws, for this HUD to draw too: an agent's ask (`ask`). The person's
   * answer comes back through `onControl` as an `answer` control. Absent: this HUD draws no pushes.
   */
  push?(name: string, args: Record<string, unknown>): void;
  /**
   * One payload of the daemon's hook stream, for the panel: a step, a verdict, an ask, a plan or a
   * turn in any realm. Absent: this HUD shows only its own realm.
   */
  event?(payload: unknown): void;
  /** What the agent said in a page, mirrored here. Absent: it is shown as a step (`act`). */
  narrate?(text: string): void;
  /** Where the HUD last drew the pointer, as it reported: for a check. Absent: not drawn yet. */
  pointer?(): readonly [number, number] | undefined;
}

/** The state of the session, as the agent's `yield` set it. */
export interface HudTurn {
  state: string;
  tone?: string;
  text?: string;
}
