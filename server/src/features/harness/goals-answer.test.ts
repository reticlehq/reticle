import { describe, expect, it } from 'vitest';
import { GoalKind, ReticleTool, Verified } from '@reticlehq/core';
import {
  UNPROVED_ANSWER,
  asksQuestion,
  extractHeldAnswerProofs,
  gradeAnswerGoal,
  parseQuestionGoals,
  unprovedGoalsMessage,
} from './goals-answer.js';
import type { ToolOutcome } from './harness.js';

const outcome = (
  name: string,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  isError = false,
): ToolOutcome => ({ id: `c-${name}`, name, args, result, isError });

describe('question-goal parsing (#2862)', () => {
  it('detects question tasks across tell me, what is, what are, find out, and how many', () => {
    expect(
      asksQuestion('Go to https://news.ycombinator.com and tell me the title of the top story'),
    ).toBe(true);
    expect(asksQuestion('What are the enabled plans?')).toBe(true);
    expect(asksQuestion('Find out the error message')).toBe(true);
    expect(asksQuestion('How many open issues exist?')).toBe(true);
    expect(asksQuestion('Click Save and verify it says "Saved"')).toBe(false);
    expect(asksQuestion('Find the Save button and click it')).toBe(false);
    expect(asksQuestion('Check that the page says "What is new"')).toBe(false);
    expect(asksQuestion(undefined)).toBe(false);
  });

  it('keeps domains intact and stops before a trailing step clause', () => {
    expect(parseQuestionGoals('What is the heading on example.com?')).toEqual([
      { text: 'the heading on example.com', kind: GoalKind.ANSWER },
    ]);
    expect(parseQuestionGoals('Tell me the price, then sign out.')).toEqual([
      { text: 'the price', kind: GoalKind.ANSWER },
    ]);
  });

  it('splits two question clauses joined by ", and tell me"', () => {
    expect(parseQuestionGoals('Tell me the title, and tell me the author')).toEqual([
      { text: 'the title', kind: GoalKind.ANSWER },
      { text: 'the author', kind: GoalKind.ANSWER },
    ]);
  });
});

describe('answer proofs from held checks (#2862)', () => {
  it('extracts positive text and element count proofs across assert, act_and_wait, run, and allOf', () => {
    const proofs = extractHeldAnswerProofs([
      outcome(
        ReticleTool.ASSERT,
        { predicate: { kind: 'text', contains: 'Show HN: Proof' } },
        { verified: Verified.YES },
      ),
      outcome(
        ReticleTool.ACT_AND_WAIT,
        {
          ref: 'e1',
          action: 'click',
          until: {
            kind: 'allOf',
            predicates: [
              { kind: 'element', query: { role: 'listitem' }, count: 3 },
              { kind: 'text', contains: 'Ignored absent', absent: true },
            ],
          },
        },
        { verified: Verified.YES },
      ),
      outcome(
        ReticleTool.RUN,
        {
          tool: ReticleTool.ASSERT,
          args: { predicate: { kind: 'text', contains: 'Via run' } },
        },
        { verified: Verified.YES },
      ),
      // Ignored: negated, anyOf, failed, unknown, and errored checks.
      outcome(
        ReticleTool.ASSERT,
        { predicate: { kind: 'not', predicate: { kind: 'text', contains: 'Negated' } } },
        { verified: Verified.YES },
      ),
      outcome(
        ReticleTool.ASSERT,
        {
          predicate: {
            kind: 'anyOf',
            predicates: [{ kind: 'text', contains: 'Maybe' }],
          },
        },
        { verified: Verified.YES },
      ),
      outcome(
        ReticleTool.ASSERT,
        { predicate: { kind: 'text', contains: 'Failed check' } },
        { verified: Verified.NO },
      ),
      outcome(
        ReticleTool.ASSERT,
        { predicate: { kind: 'text', contains: 'Unknown check' } },
        { verified: Verified.UNKNOWN },
      ),
      outcome(
        ReticleTool.ASSERT,
        { predicate: { kind: 'text', contains: 'Errored check' } },
        { verified: Verified.YES },
        true,
      ),
    ]);
    expect(proofs).toEqual([
      {
        tool: ReticleTool.ASSERT,
        kind: 'text',
        contains: 'Show HN: Proof',
        verified: Verified.YES,
      },
      {
        tool: ReticleTool.ACT_AND_WAIT,
        kind: 'element',
        count: 3,
        verified: Verified.YES,
      },
      {
        tool: ReticleTool.ASSERT,
        kind: 'text',
        contains: 'Via run',
        verified: Verified.YES,
      },
    ]);
  });

  it('requires exact normalized agreement and uses the held check text', () => {
    const goal = { text: 'the title of the top story', kind: GoalKind.ANSWER };
    const held = outcome(
      ReticleTool.ASSERT,
      { predicate: { kind: 'text', contains: 'Show HN: Proof Layer' } },
      { verified: Verified.YES },
    );

    const matched = gradeAnswerGoal(goal, '  show hn:\nproof layer  ', [held]);
    expect(matched.answer).toEqual({
      text: 'Show HN: Proof Layer',
      proof: {
        tool: ReticleTool.ASSERT,
        kind: 'text',
        contains: 'Show HN: Proof Layer',
        verified: Verified.YES,
      },
    });
    expect(matched.check.verified).toBe(Verified.YES);

    // Partial match must never verify extra unverified words.
    const partial = gradeAnswerGoal(goal, 'Show HN: Proof Layer and extra text', [held]);
    expect(partial.answer).toBeUndefined();
    expect(partial.check.verified).toBe(Verified.UNKNOWN);
    expect(partial.check.reason).toBe(
      `${UNPROVED_ANSWER}; unproved reading: "Show HN: Proof Layer and extra text"`,
    );

    const missing = gradeAnswerGoal(goal, undefined, [held]);
    expect(missing.answer).toBeUndefined();
    expect(missing.check.verified).toBe(Verified.UNKNOWN);
    expect(missing.check.reason).toBe(UNPROVED_ANSWER);
  });

  it('accepts an element count check for a numeric answer', () => {
    const goal = { text: 'how many items are in stock', kind: GoalKind.ANSWER };
    const held = outcome(
      ReticleTool.ASSERT,
      { predicate: { kind: 'element', query: { role: 'listitem' }, count: 4 } },
      { verified: Verified.YES },
    );
    const matched = gradeAnswerGoal(goal, '4', [held]);
    expect(matched.answer).toEqual({
      text: '4',
      proof: {
        tool: ReticleTool.ASSERT,
        kind: 'element',
        count: 4,
        verified: Verified.YES,
      },
    });
  });

  it('formats unproved answer goals without quoting the question as a missing page text', () => {
    const message = unprovedGoalsMessage([
      {
        kind: GoalKind.ANSWER,
        text: 'the title of the top story',
        verified: Verified.UNKNOWN,
        reason: `${UNPROVED_ANSWER}; unproved reading: "Guess"`,
      },
    ]);
    expect(message).toBe(`Not proved: ${UNPROVED_ANSWER}; unproved reading: "Guess".`);
  });
});
