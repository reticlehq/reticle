import { describe, expect, it } from 'vitest';
import { join } from 'node:path';

import { scanPackage } from '../../../../scripts/orphan-scan.mjs';

/**
 * A module that nothing imports must be declared unwired, not discovered later as dead code.
 *
 * This test does not ban orphans. It requires every deliberate orphan to be named with the reason
 * it remains, and fails when a production module becomes unreachable without that decision.
 *
 * The scan lives in `scripts/orphan-scan.mjs` so every package asks the same question the same way,
 * and so entry points are derived from this package's `exports` map rather than a literal
 * `index.ts` (#548).
 */

const PACKAGE_DIR = join(__dirname, '..');

/**
 * Modules with no production importer, each with the reason it is allowed to stay.
 *
 * Empty, and that is the point. Its one entry was `presenter.test-helpers.ts`, declared because the
 * scanner did not recognise the suffix and so counted test scaffolding as a production module. The
 * suffix is in `scripts/test-suffixes.mjs` now, shared with `prepare-dist.mjs` and
 * `directory-reach.mjs`, so the file is excluded structurally and the exception has nothing left to
 * excuse. A declared exception that compensates for a scanner's blind spot hides the blind spot.
 */
const DECLARED_UNWIRED: Record<string, string> = {
  'native-hud/native-hud.ts':
    'the entry of its own bundle, dist/native-hud.js (scripts/bundle-inject.mjs): the HUD of the ' +
    'computer realm on macOS, loaded only by reticle-hud. It is not an export of the SDK, so a ' +
    'page never pays for it on its first load, and no module imports it by design.',
};

describe('no undeclared orphan modules', () => {
  const { orphans, stale } = scanPackage(PACKAGE_DIR, DECLARED_UNWIRED);

  it('every module without a production importer is declared, with a reason', () => {
    expect(orphans).toEqual([]);
  });

  it('every declared entry is still an orphan — a wired one must be removed from the list', () => {
    expect(stale).toEqual([]);
  });
});
