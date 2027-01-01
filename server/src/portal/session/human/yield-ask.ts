import { randomUUID } from 'node:crypto';
import { AskSpecSchema, type AskSpec } from '@reticlehq/core';

/** An ask ready to send to the HUD: the checked spec and the id its answer will carry. */
export interface PreparedAsk {
  askId: string;
  spec: AskSpec;
}

/** Why an ask was refused, in one line the agent can act on. */
function refusal(issues: readonly { path: PropertyKey[]; message: string }[]): string {
  const first = issues[0];
  const where =
    first === undefined || 0 === first.path.length
      ? 'ask'
      : `ask.${first.path.map(String).join('.')}`;
  return `the ask was not shown: ${where}: ${first?.message ?? 'not a valid ask'}`;
}

/**
 * Check an agent's `ask` and give it an id. Undefined input means a plain yield (no card).
 *
 * The id is what the person's answer carries back, so the agent can match an answer to the question
 * it asked even when it asked several. Random, not a counter: two agents on one daemon must never
 * read each other's answer as their own.
 */
export function prepareAsk(
  raw: unknown,
  newId: () => string = () => `ask-${randomUUID().slice(0, 8)}`,
): { ok: true; ask: PreparedAsk } | { ok: false; reason: string } | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = AskSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: refusal(parsed.error.issues) };
  }
  return { ok: true, ask: { askId: newId(), spec: parsed.data } };
}
