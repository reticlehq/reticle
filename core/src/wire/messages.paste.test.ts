/**
 * The arguments of the `paste` action (#2285): `{ text, type? }`. The server parses them with this
 * schema before it sends the act to the page, so a malformed paste is refused with a reason.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PASTE_TYPE, PasteArg, PasteRefusal } from './constants/paste.js';
import { PasteArgsSchema } from './messages.js';

/** The message of the first issue, which is what the server sends back to the agent. */
function refusalOf(args: unknown): string | undefined {
  const parsed = PasteArgsSchema.safeParse(args);
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
}

describe('PasteArgsSchema', () => {
  it('accepts text and gives it the default type', () => {
    const parsed = PasteArgsSchema.parse({ [PasteArg.TEXT]: 'a\tb' });
    expect(parsed.text).toBe('a\tb');
    expect(parsed.type).toBe(DEFAULT_PASTE_TYPE);
  });

  it('keeps a named MIME type', () => {
    expect(PasteArgsSchema.parse({ text: '<b>a</b>', type: 'text/html' }).type).toBe('text/html');
  });

  it('accepts an empty text, because a person can paste an empty clipboard', () => {
    expect(refusalOf({ text: '' })).toBeUndefined();
  });

  it('keeps the generic action args, such as confirmDangerous and settleMs', () => {
    const parsed = PasteArgsSchema.parse({ text: 'a', confirmDangerous: true, settleMs: 0 });
    expect(parsed).toMatchObject({ confirmDangerous: true, settleMs: 0 });
  });

  it('refuses a missing or non-string text with the text refusal', () => {
    expect(refusalOf({})).toBe(PasteRefusal.TEXT_REQUIRED);
    expect(refusalOf({ text: 42 })).toBe(PasteRefusal.TEXT_REQUIRED);
  });

  it('refuses an empty or non-string type with the type refusal', () => {
    expect(refusalOf({ text: 'a', type: '' })).toBe(PasteRefusal.TYPE_INVALID);
    expect(refusalOf({ text: 'a', type: 42 })).toBe(PasteRefusal.TYPE_INVALID);
  });

  /**
   * The server's error recovery reads `<action> requires a string `<arg>`` as a malformed argument
   * and tells the agent to fix the call. Another wording gets a hint that blames Reticle.
   */
  it('words the text refusal so that error recovery reads it as a bad argument', () => {
    expect(PasteRefusal.TEXT_REQUIRED).toMatch(/^\w+ requires a string `\w+`/);
  });
});
