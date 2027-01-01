import { TRANSPORT_LIMITS } from '@reticlehq/core';

/** Marks where an over-long message had its middle removed. Named so tests assert it by value. */
const ELISION = '… [elided] …';

/**
 * Bound a message before the agent ever sees it, keeping BOTH ends.
 */
export function capMessage(message: string): string {
  const max = TRANSPORT_LIMITS.MAX_ERROR_LENGTH;
  if (max >= message.length) {
    return message;
  }
  const keep = Math.floor((max - ELISION.length) / 2);
  return `${message.slice(0, keep)}${ELISION}${message.slice(message.length - keep)}`;
}
