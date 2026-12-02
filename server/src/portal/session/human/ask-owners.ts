/**
 * Which session asked each question, so an answer reaches the session that asked.
 *
 * One control panel shows every realm's asks. An agent asks on a page; the person answers on the
 * panel, which is the desktop realm's session. The answer belongs in the page's inbox: that is the
 * one the agent reads on its next call there.
 */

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

/** For tests. */
export function resetAskOwners(): void {
  owners.clear();
}
