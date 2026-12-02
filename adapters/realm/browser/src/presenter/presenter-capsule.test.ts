/**
 * The capsule reads the run through the presenter. The counts on a finished run came from the
 * header tally, which counted only while "Show pass/fail count" was on, and that setting is off by
 * default: a run with passes ended on "Nothing proved".
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { SessionState } from '@reticlehq/core/page';
import { Presenter, LOG_KIND, LOG_RESULT } from './presenter.js';
import { until } from './presenter.test-helpers.js';

const capsuleText = (): string | null | undefined =>
  document.querySelector('[data-reticle-runbar] .reticle-rb-text')?.textContent;

describe('the capsule on a finished run', () => {
  it('counts the passes with the default settings', async () => {
    const presenter = new Presenter();
    presenter.mount();
    presenter.sessionStart();
    presenter.narrate('Checking the receipt');
    presenter.log(LOG_KIND.ACT, 'Receipt shows VAT')?.result(LOG_RESULT.PASS);
    presenter.setState(SessionState.ENDED);
    await until(() => '✓ 1 passed' === capsuleText(), 1500);
    expect(capsuleText()).toBe('✓ 1 passed');
    presenter.destroy();
  });

  it('rests with "Ready" when no run is on screen', async () => {
    const presenter = new Presenter();
    presenter.mount();
    expect(await until(() => 'Ready' === capsuleText())).toBe(true);
    presenter.destroy();
  });
});
