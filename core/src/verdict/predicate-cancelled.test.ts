/** A cancelled request matches neither success nor failure, so a claim of both never holds (#2789). */
import { describe, expect, it } from 'vitest';
import { PredicateSchema } from './predicate.js';

const claim = { kind: 'net', urlContains: '/api/generate', cancelled: true };

describe('net { cancelled: true }', () => {
  it.each([true, false])('is refused together with ok: %s', (ok) => {
    const parsed = PredicateSchema.safeParse({ kind: 'not', predicate: { ...claim, ok } });
    expect(parsed.error?.issues[0]?.message).toContain('Remove `ok`');
  });

  it('is accepted alone, and `cancelled: false` may name `ok`', () => {
    expect(PredicateSchema.safeParse(claim).success).toBe(true);
    expect(PredicateSchema.safeParse({ ...claim, cancelled: false, ok: false }).success).toBe(true);
  });
});
