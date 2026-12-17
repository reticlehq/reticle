import { describe, it, expect } from 'vitest';
import { PredicateSchema } from './predicate.js';
import { sessionBoundField } from './predicate-tree.js';

// #2398: `scope` on a text predicate takes the same query object as `element.query`.

describe('text predicate scope as an element query (#2398)', () => {
  it('accepts { role, name } as the scope', () => {
    const parsed = PredicateSchema.safeParse({
      kind: 'text',
      contains: 'Cannot be undone',
      scope: { role: 'dialog', name: 'Delete account' },
    });
    expect(parsed.success).toBe(true);
  });

  it('still accepts a CSS selector or a ref as the scope', () => {
    expect(
      PredicateSchema.safeParse({ kind: 'text', contains: 'x', scope: '[data-testid=panel]' })
        .success,
    ).toBe(true);
    expect(PredicateSchema.safeParse({ kind: 'text', contains: 'x', scope: 'e12' }).success).toBe(
      true,
    );
  });

  it('refuses a scope object with an unknown key, like element.query does', () => {
    const parsed = PredicateSchema.safeParse({
      kind: 'text',
      contains: 'x',
      scope: { role: 'dialog', nope: true },
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses a scope that is neither a string nor a query object', () => {
    expect(PredicateSchema.safeParse({ kind: 'text', contains: 'x', scope: 3 }).success).toBe(
      false,
    );
  });

  it('an object scope is not a session-bound ref, so the flow can still be saved', () => {
    expect(
      sessionBoundField({
        kind: 'text',
        contains: 'x',
        scope: { role: 'dialog', name: 'Delete account' },
      }),
    ).toBeUndefined();
  });
});
