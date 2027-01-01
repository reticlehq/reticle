import { describe, expect, it } from 'vitest';
import { resolveSyncIntervalMs } from './cloud-cli.js';

/*
 * `reticle sync --watch` sleeps this long between syncs. A value that is not a positive whole number
 * of milliseconds made `setTimeout` fall back to 1 ms, so the watch loop synced in a hot loop.
 */
describe('resolveSyncIntervalMs', () => {
  it('uses the default when the variable is not set', () => {
    expect(resolveSyncIntervalMs(undefined)).toBe(60_000);
  });

  it('takes a positive number of milliseconds', () => {
    expect(resolveSyncIntervalMs('5000')).toBe(5000);
    expect(resolveSyncIntervalMs('2500.7')).toBe(2500);
  });

  it.each(['30s', '', '  ', '-5', '0', 'Infinity', '1e12'])(
    "uses the default for '%s', which setTimeout would turn into 1 ms",
    (raw) => {
      expect(resolveSyncIntervalMs(raw)).toBe(60_000);
    },
  );
});
