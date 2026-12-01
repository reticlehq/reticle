import { describe, expect, it } from 'vitest';
import { AskKind, ASK_LIMITS, HumanControlKind } from './constants/session-constants.js';
import { AskSpecSchema, HumanControlDataSchema } from './messages.js';

const choice = (n: number): string[] => Array.from({ length: n }, (_, i) => `Option ${i + 1}`);

describe('AskSpecSchema: what an agent may ask a person', () => {
  it('accepts a text question, which is what a bare yield note always was', () => {
    const parsed = AskSpecSchema.parse({
      kind: AskKind.TEXT,
      question: 'Which email for the test account?',
    });
    expect(parsed.kind).toBe(AskKind.TEXT);
  });

  it('accepts a choice with options and keeps the order the agent gave', () => {
    const parsed = AskSpecSchema.parse({
      kind: AskKind.CHOICE,
      question: 'Which Delete?',
      options: choice(3),
    });
    expect(parsed.options).toEqual(['Option 1', 'Option 2', 'Option 3']);
  });

  it('refuses a choice or a multi with fewer than two options: there is nothing to choose', () => {
    expect(
      AskSpecSchema.safeParse({ kind: AskKind.CHOICE, question: 'q', options: choice(1) }).success,
    ).toBe(false);
    expect(AskSpecSchema.safeParse({ kind: AskKind.MULTI, question: 'q' }).success).toBe(false);
  });

  it('refuses more options than a person can answer with one key', () => {
    const tooMany = choice(ASK_LIMITS.MAX_OPTIONS + 1);
    expect(
      AskSpecSchema.safeParse({ kind: AskKind.CHOICE, question: 'q', options: tooMany }).success,
    ).toBe(false);
  });

  it('refuses two options with the same label, which would make an answer ambiguous', () => {
    const dup = ['Same', 'Same'];
    expect(
      AskSpecSchema.safeParse({ kind: AskKind.CHOICE, question: 'q', options: dup }).success,
    ).toBe(false);
  });

  it('requires the field to fill for a secret: Reticle fills it, the agent never sees the value', () => {
    expect(AskSpecSchema.safeParse({ kind: AskKind.SECRET, question: '2FA code' }).success).toBe(
      false,
    );
    expect(
      AskSpecSchema.safeParse({ kind: AskKind.SECRET, question: '2FA code', target: 'e12' })
        .success,
    ).toBe(true);
  });

  it('refuses options on a kind that takes none', () => {
    expect(
      AskSpecSchema.safeParse({ kind: AskKind.TEXT, question: 'q', options: choice(2) }).success,
    ).toBe(false);
  });

  it('carries the reason the agent gives, for the card under the question', () => {
    const parsed = AskSpecSchema.parse({
      kind: AskKind.CONFIRM,
      question: 'Send 312 invoices?',
      why: 'It cannot be undone',
    });
    expect(parsed.why).toBe('It cannot be undone');
  });

  it('refuses an empty question and one longer than the card holds', () => {
    expect(AskSpecSchema.safeParse({ kind: AskKind.TEXT, question: '' }).success).toBe(false);
    const long = 'x'.repeat(ASK_LIMITS.MAX_QUESTION_LENGTH + 1);
    expect(AskSpecSchema.safeParse({ kind: AskKind.TEXT, question: long }).success).toBe(false);
  });
});

describe('HumanControlDataSchema: the new human controls stay one narrowed shape', () => {
  it('narrows an answer with the ask it answers and its value', () => {
    const parsed = HumanControlDataSchema.parse({
      kind: HumanControlKind.ANSWER,
      askId: 'ask-1',
      value: ['Option 2'],
    });
    expect(parsed).toMatchObject({ kind: 'answer', askId: 'ask-1', value: ['Option 2'] });
  });

  it('narrows a skipped answer, which carries no value', () => {
    const parsed = HumanControlDataSchema.parse({
      kind: HumanControlKind.ANSWER,
      askId: 'ask-1',
      skipped: true,
    });
    expect(parsed.skipped).toBe(true);
  });

  it('narrows a handback with the changes the person made', () => {
    const parsed = HumanControlDataSchema.parse({
      kind: HumanControlKind.HANDBACK,
      changes: ['Email changed', 'Plan: Monthly → Yearly'],
    });
    expect(parsed.changes).toHaveLength(2);
  });

  it('still narrows the old message shape unchanged, so an old HUD keeps working', () => {
    const parsed = HumanControlDataSchema.parse({
      kind: HumanControlKind.MESSAGE,
      text: 'use the yearly plan',
    });
    expect(parsed).toEqual({ kind: 'message', text: 'use the yearly plan' });
  });

  it('refuses a handback list longer than the agent can read in one result', () => {
    const changes = Array.from({ length: ASK_LIMITS.MAX_CHANGES + 1 }, (_, i) => `change ${i}`);
    expect(
      HumanControlDataSchema.safeParse({ kind: HumanControlKind.HANDBACK, changes }).success,
    ).toBe(false);
  });
});
