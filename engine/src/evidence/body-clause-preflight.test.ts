/**
 * A `bodyContains` clause against a session that cannot record bodies should be refused BEFORE the
 * action, not after it.
 *
 * Reported: `act_and_wait` with `{ kind: "net", urlContains, bodyContains }` matched the right call
 * — "2 calls observed, 0 errors" — and returned `verified: "no"` with *"a matching call with no
 * recorded body"*, because that project's `connect()` does not pass `captureNetworkBodies`. The
 * reporter could not enable it: not their project's config to change for an unrelated verification
 * task. They fell back to a DOM text assertion, which is weaker evidence than the wire payload.
 *
 * The action was spent to learn something knowable in advance. On a drive that mutates state, an
 * action is not always repeatable — which is what makes this worth a pre-flight rather than a better
 * failure message.
 *
 * The asymmetry that governs every case here: refuse only on a DECLARED "off". An SDK too old to
 * announce the setting says nothing, and refusing on silence would break every session predating the
 * announcement for a clause many of them can satisfy.
 */

import { describe, expect, it } from 'vitest';
import { bodyClauseRefusal } from './body-capture-remedy.js';

const NET = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'net',
  urlContains: '/api/orders',
  bodyContains: 'confirmed',
  ...over,
});

describe('a body clause is refused before the action is spent', () => {
  it('refuses when the session has DECLARED body capture off', () => {
    const refusal = bodyClauseRefusal(NET(), { captureBodies: false });
    expect(refusal, 'the answer was knowable before the click').toBeTypeOf('string');
    expect(refusal).toContain('captureNetworkBodies');
  });

  it('does not refuse when capture is on', () => {
    expect(bodyClauseRefusal(NET(), { captureBodies: true })).toBeUndefined();
  });

  it('does not refuse when the SDK never said — silence is not a no', () => {
    // An SDK predating the announcement sends nothing. Refusing here would break every older session
    // for a clause many of them satisfy perfectly well.
    expect(bodyClauseRefusal(NET(), {})).toBeUndefined();
  });

  it('names the version instead of the setting when the SDK is too old to have it', () => {
    const refusal = bodyClauseRefusal(NET(), { captureBodies: false, sdkVersion: '2.1.0' });
    expect(refusal).toContain('2.1.0');
    expect(
      refusal,
      'the same rule as the post-hoc remedy — do not print an absent option',
    ).not.toContain('captureNetworkBodies');
  });

  it('ignores a predicate with no body clause', () => {
    expect(
      bodyClauseRefusal(NET({ bodyContains: undefined }), { captureBodies: false }),
    ).toBeUndefined();
  });

  it('sees a body clause nested inside allOf', () => {
    // The reported shape is an `allOf` — a route clause, a console clause, and the net clause that
    // needs bodies. Checking only the top level would miss every realistic call.
    const refusal = bodyClauseRefusal(
      { kind: 'allOf', predicates: [{ kind: 'route', pathname: '/x' }, NET()] },
      { captureBodies: false },
    );
    expect(refusal).toBeTypeOf('string');
  });

  it('sees requestBodyContains too', () => {
    const refusal = bodyClauseRefusal(
      NET({ bodyContains: undefined, requestBodyContains: 'sku-1' }),
      { captureBodies: false },
    );
    expect(refusal).toBeTypeOf('string');
  });
});

describe('a failed response keeps its body, so a clause on one is answerable (#2129)', () => {
  const OFF = { captureBodies: false };
  const matches = (over: Record<string, unknown>): Record<string, unknown> =>
    NET({ bodyContains: undefined, bodyMatches: { error: 'invalid' }, ...over });

  it('allows a response body clause that expects a failed status', () => {
    expect(bodyClauseRefusal(matches({ status: 400 }), OFF)).toBeUndefined();
    expect(bodyClauseRefusal(NET({ status: 503 }), OFF)).toBeUndefined();
  });

  it('still refuses a status below 400, and a clause with no status', () => {
    expect(bodyClauseRefusal(matches({ status: 200 }), OFF)).toBeTypeOf('string');
    expect(bodyClauseRefusal(matches({ status: 399 }), OFF)).toBeTypeOf('string');
    expect(bodyClauseRefusal(matches({}), OFF)).toBeTypeOf('string');
  });

  it('still refuses a request body clause, which a failed status does not record', () => {
    const request = { bodyContains: undefined, requestBodyMatches: { sku: 1 }, status: 400 };
    expect(bodyClauseRefusal(NET(request), OFF)).toBeTypeOf('string');
    expect(bodyClauseRefusal(NET({ ...request, bodyContains: 'invalid' }), OFF)).toBeTypeOf(
      'string',
    );
  });

  it('reads the status from the clause that has the body, not from its neighbour', () => {
    const failed = matches({ urlContains: '/a', status: 400 });
    const allOf = (...predicates: unknown[]): unknown => ({ kind: 'allOf', predicates });
    expect(bodyClauseRefusal(allOf(failed), OFF)).toBeUndefined();
    expect(
      bodyClauseRefusal(allOf(failed, matches({ urlContains: '/b', status: 200 })), OFF),
    ).toBeTypeOf('string');
    expect(
      bodyClauseRefusal(
        allOf({ kind: 'net', urlContains: '/a', status: 400 }, matches({ urlContains: '/b' })),
        OFF,
      ),
    ).toBeTypeOf('string');
  });

  it('refuses when the page declared that it keeps no error bodies either', () => {
    const clause = matches({ status: 400 });
    expect(bodyClauseRefusal(clause, { ...OFF, captureErrorBodies: false })).toBeTypeOf('string');
    expect(bodyClauseRefusal(clause, { ...OFF, captureErrorBodies: true })).toBeUndefined();
  });
});
