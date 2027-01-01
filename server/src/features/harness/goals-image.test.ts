import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import { checkGoals, parseGoals } from './goals.js';

// Seen on a held-out task: "Open the Poetry category and check that the first book is "A Light in
// the Attic"". The page shows the title cut short ("A Light in the ..."), and the whole title only
// as the name of its cover picture, so the text check read "no". A goal is also shown as the name of
// a picture a person can see.
describe('a goal the page shows as the name of a picture', () => {
  it('is checked as a visible picture with that name when the text check finds no text', async () => {
    const asked: unknown[] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      if (ReticleTool.ASSERT === name) {
        asked.push(args['predicate']);
        const text = 'text' === (args['predicate'] as { kind?: string }).kind;
        return Promise.resolve({ verified: text ? 'no' : 'yes' });
      }
      if (ReticleTool.SCROLL_TO === name) {
        return Promise.resolve({ found: true, element: { name: 'A Light in the Attic' } });
      }
      return Promise.resolve({ tree: '- img "A Light in the Attic" (ref=e9)' });
    };
    const [check] = await checkGoals(
      invoke,
      parseGoals('check that the page shows "A Light in the Attic"'),
      '',
    );
    expect(check?.verified).toBe('yes');
    expect(asked).toEqual([
      { kind: 'text', contains: 'A Light in the Attic' },
      { kind: 'element', query: { role: 'img', name: 'A Light in the Attic' }, state: 'visible' },
    ]);
  });
});
