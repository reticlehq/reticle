/**
 * Which session asked each question, so an answer reaches the session that asked.
 *
 * One control panel shows every realm's asks. An agent asks on a page; the person answers on the
 * panel, which is the desktop realm's session. The answer belongs in the page's inbox: that is the
 * one the agent reads on its next call there.
 */

import { HumanControlKind, type HumanControlData } from '@reticlehq/core';

/** Asks remembered. An ask is answered within a run; the oldest leave first. */
const KEPT = 200;
const owners = new Map<string, string>();

export function rememberAskOwner(askId: string, sessionId: string): void {
  owners.delete(askId);
  owners.set(askId, sessionId);
  while (owners.size > KEPT) {
    const oldest = owners.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    owners.delete(oldest);
  }
}

/** The session that asked, or undefined when this daemon did not see the ask. */
export function askOwner(askId: string): string | undefined {
  return owners.get(askId);
}

/**
 * Asks that Reticle made itself, not an agent: whether an agent may open an app. The answer goes
 * to the code that asked, and never to an agent's inbox, where an agent could read it as its own.
 */
const ownAsks = new Map<string, (answer: HumanControlData) => void>();

/** The owner a panel is told when it answered an ask that Reticle made itself. */
export const OWN_ASK_OWNER = 'reticle';

/** Give the answer to this ask to `take`, whichever panel or page it comes from. */
export function takeOwnAnswer(askId: string, take: (answer: HumanControlData) => void): void {
  ownAsks.set(askId, take);
}

/** True when the control answered an ask Reticle made itself: it was taken, and goes no further. */
export function answerOwnAsk(control: HumanControlData): boolean {
  if (HumanControlKind.ANSWER !== control.kind || control.askId === undefined) {
    return false;
  }
  const take = ownAsks.get(control.askId);
  if (take === undefined) {
    return false;
  }
  ownAsks.delete(control.askId);
  take(control);
  return true;
}

/** For tests. */
export function resetAskOwners(): void {
  owners.clear();
  ownAsks.clear();
}
