import { describe, expect, it } from 'vitest';
import { AskKind } from '@reticlehq/core';
import { prepareAsk } from './yield-ask.js';

describe('prepareAsk: a yield ask is checked before a card is drawn', () => {
  it('is undefined for a plain yield', () => {
    expect(prepareAsk(undefined)).toBeUndefined();
  });

  it('gives a valid ask an id its answer will carry', () => {
    const result = prepareAsk({ kind: AskKind.TEXT, question: 'Which email?' }, () => 'ask-x');
    expect(result).toEqual({
      ok: true,
      ask: { askId: 'ask-x', spec: { kind: 'text', question: 'Which email?' } },
    });
  });

  it('refuses a choice with one option and says which field is wrong', () => {
    const result = prepareAsk({
      kind: AskKind.CHOICE,
      question: 'q',
      options: ['A'],
    });
    expect(result).toMatchObject({ ok: false });
    expect(false === result?.ok ? result.reason : '').toContain('ask.options');
  });

  it('gives two asks two different ids by default', () => {
    const one = prepareAsk({ kind: AskKind.TEXT, question: 'q' });
    const two = prepareAsk({ kind: AskKind.TEXT, question: 'q' });
    if (one?.ok !== true || two?.ok !== true) {
      throw new Error('both asks should be valid');
    }
    expect(one.ask.askId).not.toBe(two.ask.askId);
  });
});
