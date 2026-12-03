/**
 * A `net` miss in the window an action opened was told "requests made before the SDK attached are
 * never captured". The window started at the action, when the SDK was attached, so the caveat was
 * false. It sent an agent looking for a startup request in a click (Atlas dispatch). The act passes
 * its floor as `since`, not on the predicate, and the net and console checks read only the
 * predicate's own field.
 */
import { describe, expect, it } from 'vitest';
import type { ReticleEvent } from '@reticlehq/core';
import { evaluatePredicate, type PredicateSession } from './predicate/predicate.js';

const empty: PredicateSession = {
  command: () => Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result: {} }),
  eventsSince: (): ReticleEvent[] => [],
  onEvent: () => () => undefined,
  elapsed: () => 500,
};

describe('a check in the window an action opened', () => {
  it('does not say a net miss could be a request from before attach', async () => {
    const result = await evaluatePredicate(empty, { kind: 'net', urlContains: '/api/x' }, 120);
    expect(result.pass).toBe(false);
    expect(result.failureReason).not.toMatch(/SDK attached/);
  });

  it('still says it over the window that starts at attach', async () => {
    const result = await evaluatePredicate(empty, { kind: 'net', urlContains: '/api/x' }, 0);
    expect(result.failureReason).toMatch(/SDK attached/);
  });
});
