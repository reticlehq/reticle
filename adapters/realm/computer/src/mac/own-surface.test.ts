import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The helper is compiled from its source: a generous ceiling, not a duration under test. */
const COMPILE_TIMEOUT_MS = 180_000;
const SOURCE = fileURLToPath(new URL('../../native/mac/reticle-ax.swift', import.meta.url));

function hasSwift(): boolean {
  if ('darwin' !== process.platform) {
    return false;
  }
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// On a pinned Dia tab, a click on "Learn more" was refused: "a person cannot reach link: a
// AXWebArea of Reticle ... is over it". The cover was the overlay of Reticle Desktop, a floating
// panel at the bottom of the screen. It is a surface of Reticle, as the HUD is, and not a cover.
describe.skipIf(!hasSwift())('the windows that are surfaces of Reticle', () => {
  let dir = '';
  let helper = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'reticle-ax-'));
    helper = join(dir, 'reticle-ax');
    execFileSync('xcrun', ['swiftc', SOURCE, '-o', helper], { stdio: 'ignore' });
  }, COMPILE_TIMEOUT_MS);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  /** owner name, bundle id, window title, window layer. */
  const own = (...window: string[]): boolean =>
    (
      JSON.parse(execFileSync(helper, ['own-surface', ...window], { encoding: 'utf8' })) as {
        own: boolean;
      }
    ).own;

  it('counts the overlay of Reticle Desktop, by its bundle id and its title', () => {
    expect(own('reticle-desktop', 'sh.reticle.desktop', 'Reticle overlay', '4')).toBe(true);
  });

  it('counts the overlay when the window server gives no title, by its floating layer', () => {
    expect(own('reticle-desktop', 'sh.reticle.desktop', '', '4')).toBe(true);
  });

  it('counts the HUD of the realm', () => {
    expect(own('reticle-hud', '', '', '0')).toBe(true);
  });

  it('does not count the main window of Reticle Desktop: it takes clicks', () => {
    expect(own('reticle-desktop', 'sh.reticle.desktop', 'Reticle', '0')).toBe(false);
    expect(own('reticle-desktop', 'sh.reticle.desktop', '', '0')).toBe(false);
  });

  it('does not count a window of another application with the same title', () => {
    expect(own('Dia', 'company.thebrowser.dia', 'Reticle overlay', '4')).toBe(false);
  });
});
