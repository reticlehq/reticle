import { describe, expect, it } from 'vitest';
import { OutwardAction, outwardActionOf, outwardActionsAsked } from './security.js';

// Seen on a held-out task: "Mark all of them as complete and check that the page says "0 items
// left"". The control "Mark all as complete" is a state change, and the journey asked for it, but in
// other words: "of them" stood between "mark all" and "as complete", so the drive was refused it.
describe('mark all, in the words a person uses', () => {
  it('is asked for with a few words in between', () => {
    for (const journey of [
      'Mark all of them as complete and check the count',
      'mark them all as done',
      'Mark every todo as complete',
      'mark all as complete',
    ]) {
      expect(outwardActionsAsked(journey)).toContain(OutwardAction.CHANGE_STATE);
    }
    expect(outwardActionsAsked('do not mark all of them as complete')).not.toContain(
      OutwardAction.CHANGE_STATE,
    );
    expect(outwardActionsAsked('mark the first todo and check it')).toEqual([]);
  });

  it('still reads the control as a state change', () => {
    expect(outwardActionOf('Mark all as complete', 'checkbox')).toBe(OutwardAction.CHANGE_STATE);
  });
});
