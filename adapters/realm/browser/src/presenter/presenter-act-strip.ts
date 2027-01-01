import { ACT_STRIP, LIVENESS_ATTR } from './presenter-config.js';

export interface ActStripParts {
  line: HTMLElement | undefined;
  strip: HTMLElement | undefined;
  root: HTMLElement | undefined;
  /** The label inside the minimised-chat capsule; mirrors the act strip. */
  pill: HTMLElement | undefined;
}

export interface ActStripText {
  raw: string;
  idle: boolean;
  /** Steps of the Harness run driving now, when it drives. */
  harnessSteps: number | undefined;
  /** The last action painted, or '' when none was. */
  lastAction: string;
}

/**
 * Sync act-strip text + the live/idle state.
 *
 * The liveness is mirrored onto the overlay root as well as the strip, because that is what the
 * status COLOUR resolves against: the page glow, the collapsed FAB's halo and the minimised
 * capsule all live outside the strip and still have to say whether the agent is working.
 */
export function paintActStrip(parts: ActStripParts, at: ActStripText): void {
  // While the Harness drives, the header names it: "Testing · Harness · 7 steps".
  const text = at.harnessSteps === undefined ? at.raw : ACT_STRIP.harnessTesting(at.harnessSteps);
  if (parts.line !== undefined) {
    parts.line.textContent = text;
    parts.line.removeAttribute('title');
  }
  const liveness = at.idle ? 'idle' : 'active';
  parts.strip?.setAttribute('data-liveness', liveness);
  parts.root?.setAttribute(LIVENESS_ATTR, liveness);
  if (parts.pill !== undefined) {
    // The capsule reads "logo | what the agent did | how long ago | expand", so it takes the
    // ACTION, never the composed "idle · 12s since last action" line the strip shows: the age
    // lives in its own slot next to it.
    let pill = text;
    if (at.idle) {
      pill = '' === at.lastAction ? ACT_STRIP.READY : at.lastAction;
    }
    parts.pill.textContent = pill;
  }
}
