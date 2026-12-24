import { describe, it, expect } from 'vitest';
import {
  asRef,
  ReticleCommand,
  type CommandResult,
  type ElementDescriptor,
  type ElementQuery,
  type MatchResult,
  type ReticleEvent,
} from '@reticlehq/core';

import { evaluatePredicate, type PredicateSession } from './predicate.js';
import type { Predicate } from './predicate-eval.js';
import { captureBaselines } from '@/evidence/baseline.js';

// #2398: `text.scope` took only a string, while `element.query` takes `{ role, name }`. An agent that
// wrote the same object for `scope` was refused. These tests drive the whole text check: the engine
// must resolve the object to ONE element first, then run the text check inside that element.

const SCOPE = { role: 'dialog', name: 'Delete account' } as const;

function element(ref: string): ElementDescriptor {
  return { ref: asRef(ref), role: 'dialog', name: 'Delete account', states: [], visible: true };
}

/** A page whose MATCH answers come from `answer`, and which records every query it was sent. */
class RecordingSession implements PredicateSession {
  readonly queries: ElementQuery[] = [];

  constructor(private readonly answer: (query: ElementQuery) => MatchResult) {}

  elapsed(): number {
    return 0;
  }

  command(name: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
    if (ReticleCommand.MATCH !== name) {
      return Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result: {} });
    }
    const query = (args['query'] ?? {}) as ElementQuery;
    this.queries.push(query);
    return Promise.resolve({
      kind: 'command_result',
      id: 'x',
      ok: true,
      result: this.answer(query),
    });
  }

  eventsSince(): ReticleEvent[] {
    return [];
  }

  onEvent(): () => void {
    return () => undefined;
  }
}

const NONE: MatchResult = { matched: false, count: 0, elements: [] };

/** One dialog on the page; the text is found only when the check is scoped to that dialog's ref. */
function pageWithOneDialog(): RecordingSession {
  return new RecordingSession((query) => {
    if ('dialog' === query.role) {
      return { matched: true, count: 1, elements: [element('e5')] };
    }
    if ('e5' === query.scope && 'Cannot be undone' === query.text) {
      return { matched: true, count: 1, elements: [element('e9')] };
    }
    return NONE;
  });
}

describe('text predicate: scope as an element query (#2398)', () => {
  it('resolves an object scope to one element, then checks the text inside it', async () => {
    const session = pageWithOneDialog();
    const predicate: Predicate = { kind: 'text', contains: 'Cannot be undone', scope: SCOPE };

    const result = await evaluatePredicate(session, predicate, 0);

    expect(result.pass).toBe(true);
    // The scope was asked first, exactly as written, and the text check ran inside the ref it gave.
    expect(session.queries[0]).toEqual(SCOPE);
    expect(session.queries[1]).toMatchObject({ text: 'Cannot be undone', scope: 'e5' });
  });

  it('keeps `self` on the text check that runs inside the resolved element', async () => {
    const session = new RecordingSession((query) => {
      if ('dialog' === query.role) {
        return { matched: true, count: 1, elements: [element('e5')] };
      }
      return { matched: true, count: 1, elements: [element('e5')] };
    });

    await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Delete account', scope: SCOPE, self: true },
      0,
    );

    expect(session.queries[1]).toMatchObject({ scope: 'e5', self: true });
  });

  it('a scope that matches nothing fails a present check and never widens to the page', async () => {
    const session = new RecordingSession(() => NONE);

    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE },
      0,
    );

    expect(result.pass).toBe(false);
    expect(result.failureReason).toContain('scope');
    // Only the scope was asked. A text check on the whole page would be the false green.
    expect(session.queries).toHaveLength(1);
  });

  it('a scope that matches nothing satisfies an absence check, as a string scope does', async () => {
    const session = new RecordingSession(() => NONE);

    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE, absent: true },
      0,
    );

    expect(result.pass).toBe(true);
    expect(JSON.stringify(result.evidence)).toContain('scopeMissing');
  });

  it('a scope that matches several elements is refused, with the count, as not proved', async () => {
    const session = new RecordingSession(() => ({
      matched: true,
      count: 2,
      elements: [element('e5'), element('e6')],
    }));

    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE },
      0,
    );

    expect(result.pass).toBe(false);
    expect(result.failureReason).toContain('2');
    expect(result.inconclusive).toBeDefined();
    expect(session.queries).toHaveLength(1);
  });

  it('a string scope still goes straight to the text check, with no extra round-trip', async () => {
    const session = new RecordingSession((query) =>
      '#dialog' === query.scope ? { matched: true, count: 1, elements: [element('e9')] } : NONE,
    );

    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Cannot be undone', scope: '#dialog' },
      0,
    );

    expect(result.pass).toBe(true);
    expect(session.queries).toHaveLength(1);
    expect(session.queries[0]).toMatchObject({ scope: '#dialog' });
  });

  it('the before-reading of a `changed` check resolves the same object scope', async () => {
    const session = new RecordingSession((query) => {
      if ('dialog' === query.role) {
        return { matched: true, count: 1, elements: [element('e5')] };
      }
      return 'e5' === query.scope
        ? { matched: true, count: 1, elements: [{ ...element('e9'), text: 'Saved' }] }
        : NONE;
    });
    const predicate: Predicate = {
      kind: 'text',
      scope: SCOPE,
      satisfies: { property: 'changed' },
    };

    const baselines = await captureBaselines(session, predicate);

    expect(baselines.get(predicate)).toEqual({ taken: true, value: 'Saved' });
    expect(session.queries.some((q) => 'e5' === q.scope)).toBe(true);
  });

  it('asks for the scope exactly as written, with no text or visibility added to it', async () => {
    const session = pageWithOneDialog();

    await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE, visible: true },
      0,
    );

    // `visible` belongs to the text check. The dialog being found must not depend on it.
    expect(session.queries[0]).toEqual(SCOPE);
  });
});

// The scope and the text check are two round trips. A re-render between them replaces the scope
// element, so its ref is detached and the page reads the scope as missing. An absence in a missing
// scope passes, so without a second look the check passes on text that is still on the screen.
describe('text predicate: the scope element is replaced between the two round trips', () => {
  /** The dialog re-renders `replacements` times: each text check sees the ref of the old node. */
  function pageThatReRenders(replacements: number): RecordingSession {
    let scopeAsks = 0;
    return new RecordingSession((query) => {
      if ('dialog' === query.role) {
        scopeAsks += 1;
        return { matched: true, count: 1, elements: [element(`e${String(scopeAsks)}`)] };
      }
      if (scopeAsks <= replacements) {
        return { matched: false, count: 0, elements: [], scopeMissing: true };
      }
      if (`e${String(scopeAsks)}` === query.scope && 'Cannot be undone' === query.text) {
        return { matched: true, count: 1, elements: [element('e9')] };
      }
      return NONE;
    });
  }

  it('finds the scope again, and does not pass an absence while the text is still there', async () => {
    const session = pageThatReRenders(1);

    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE, absent: true },
      0,
    );

    expect(result.pass).toBe(false);
    expect(session.queries.filter((q) => 'dialog' === q.role)).toHaveLength(2);
  });

  it('finds the text in the new scope element when it is present', async () => {
    const result = await evaluatePredicate(
      pageThatReRenders(1),
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE },
      0,
    );

    expect(result.pass).toBe(true);
  });

  it('says the absence is not proved when the scope is replaced at each look', async () => {
    const result = await evaluatePredicate(
      pageThatReRenders(99),
      { kind: 'text', contains: 'Cannot be undone', scope: SCOPE, absent: true },
      0,
    );

    expect(result.pass).toBe(false);
    expect(result.inconclusive).toContain('replaced');
  });

  it('takes no before-reading from a scope that was replaced at each look', async () => {
    const session = pageThatReRenders(99);
    const predicate: Predicate = {
      kind: 'text',
      scope: SCOPE,
      satisfies: { property: 'changed' },
    };

    const baselines = await captureBaselines(session, predicate);

    // A reading of "" would call any text after the action "changed".
    expect(baselines.get(predicate)).toBeUndefined();
  });
});
