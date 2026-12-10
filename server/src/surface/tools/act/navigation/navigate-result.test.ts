import { describe, expect, it } from 'vitest';
import { navigateResult } from './navigate-result.js';
import { historyResult, leftAppResult } from './history-result.js';
import { NavigateHistory } from '@reticlehq/core';

describe('navigation reporting strips Reticle lease params', () => {
  it('strips __reticle_session from navigateResult url and landedOn', () => {
    const out = navigateResult(
      { ok: true, url: 'https://app.test/windows?__reticle_session=lease-123&tab=2' },
      {
        sessionId: 'lease-123',
        landedOn: 'https://app.test/login?__reticle_session=lease-123',
      },
      120,
    );

    expect(out.url).toBe('https://app.test/windows?tab=2');
    expect(out.landedOn).toBe('https://app.test/login');
    expect(out.note).not.toContain('__reticle_session');
  });

  it('strips __reticle_session from historyResult and leftAppResult urls', () => {
    const settled = historyResult(
      NavigateHistory.BACK,
      {
        sessionId: 'lease-1',
        url: 'https://app.test/orders?__reticle_session=lease-1',
        settled: true,
      },
      50,
    );
    expect(settled.url).toBe('https://app.test/orders');

    const left = leftAppResult(
      NavigateHistory.FORWARD,
      'https://external.test/pdf?__reticle_session=lease-1',
      50,
    );
    expect(left.url).toBe('https://external.test/pdf');
  });
});
