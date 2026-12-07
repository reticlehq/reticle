import { describe, expect, it } from 'vitest';
import { leaseNotConnectedHint } from './lease-hint.js';

/*
 * Seen on a held-out task: every lease on http://uitestingplayground.com answered
 * sdk_never_dialled, and the hint said the page "may carry no Reticle SDK" and to run init. The
 * reader was on the page. Chrome blocks a page that is not a secure context from dialling
 * loopback, and the Local Network Access grant does not apply to it, so no install could help.
 */
describe('a lease on a plain-http page that is not on this machine', () => {
  it('says the browser blocks the dial, not that the SDK is missing', () => {
    const hint = leaseNotConnectedHint('http://uitestingplayground.com/textinput', 4400, {
      previouslyConnected: true,
    });
    expect(hint).toContain('not a secure context');
    expect(hint).toContain('https://uitestingplayground.com/textinput');
    expect(hint).not.toContain('init');
  });

  it('keeps the other causes for an https page and for a page on this machine', () => {
    expect(leaseNotConnectedHint('https://example.com/', 4400)).not.toContain(
      'not a secure context',
    );
    expect(leaseNotConnectedHint('http://localhost:5173/', 4400)).not.toContain(
      'not a secure context',
    );
  });
});
