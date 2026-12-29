import { ACT_SEQ_FIELD } from '@reticlehq/core/page';

/**
 * How many acts this page has run, so a request names the act that came before it (#2818).
 *
 * The page runs one thread. A request an act causes is created after the page ran that act, and a
 * late request of the act before was created earlier. So a request stamped with this count when it
 * is SENT belongs to that act exactly, where comparing a send time with an act's start in whole
 * milliseconds is not exact at a tie. The count starts at 0 with the document: requests before the
 * first act carry 0.
 */
let acts = 0;

/** Count one more act, and return its number. `executeAction` calls this when an act starts. */
export function beginAct(): number {
  acts += 1;
  return acts;
}

/** The number of the act this page ran last, or 0 before any act. */
export function currentAct(): number {
  return acts;
}

/** A request's send-time fields, stamped with the act the page ran last. */
export function stampAct(fields: Record<string, unknown>): Record<string, unknown> {
  return { ...fields, [ACT_SEQ_FIELD]: acts };
}
