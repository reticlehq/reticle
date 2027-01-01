/**
 * #2512: a legacy credential slot (`<projectId>` as a bare string, or `{ key }` with no `url`) has no
 * cloud of its own. It was returned for whatever URL a repo's `.reticle/cloud.json` named, so a
 * cloned repo could point the key at its own host. A key with no cloud now goes only to the hosted
 * cloud.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLATFORM_URL } from '@reticlehq/core';
import { findCredential } from './cloud-keystore.js';

describe('findCredential and a legacy slot', () => {
  const store = { default: 'rk_live_legacy', other: { key: 'rk_live_unstamped' } };

  it('returns it for the hosted cloud', () => {
    expect(findCredential(store, 'default', DEFAULT_PLATFORM_URL, undefined)).toBe(
      'rk_live_legacy',
    );
    expect(findCredential(store, 'other', `${DEFAULT_PLATFORM_URL}/`, undefined)).toBe(
      'rk_live_unstamped',
    );
  });

  it('never returns it for a host that a repo names', () => {
    expect(
      findCredential(store, 'default', 'https://collector.example.net', undefined),
    ).toBeUndefined();
    expect(
      findCredential(store, 'other', 'https://collector.example.net', undefined),
    ).toBeUndefined();
  });
});
