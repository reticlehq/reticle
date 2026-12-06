import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import { NO_STREAK, nextStreak, repeatsNavigation } from './harness.js';

const go = (url: string) => ({
  name: ReticleTool.NAVIGATE,
  args: { url },
  isError: false,
  result: {},
});
const click = {
  name: ReticleTool.ACT_AND_WAIT,
  args: { ref: 'e1', action: 'click' },
  isError: false,
  result: {},
};

// Seen on a long task through Reticle Desktop's engine (the-internet login): after its login
// failed, the drive opened /login more than 20 times in a row, until its step budget ran out.
describe('a drive that opens the same page again and again', () => {
  it('is refused the third time in a row, and Reticle params do not make it a new page', () => {
    let s = NO_STREAK;
    s = nextStreak(s, go('https://a.test/login?__reticle_session=lease-1'));
    expect(repeatsNavigation(s, go('https://a.test/login'))).toBe(false);
    s = nextStreak(s, go('https://a.test/login'));
    expect(repeatsNavigation(s, go('https://a.test/login'))).toBe(true);
    expect(repeatsNavigation(s, go('https://a.test/secure'))).toBe(false);
  });

  it('starts again after an action, another page, or a navigation that failed', () => {
    const twice = nextStreak(
      nextStreak(NO_STREAK, go('https://a.test/login')),
      go('https://a.test/login'),
    );
    expect(repeatsNavigation(nextStreak(twice, click), go('https://a.test/login'))).toBe(false);
    const other = nextStreak(twice, go('https://a.test/secure'));
    expect(repeatsNavigation(other, go('https://a.test/login'))).toBe(false);
    const failed = nextStreak(twice, { ...go('https://a.test/login'), isError: true });
    expect(failed).toEqual(twice);
  });
});
