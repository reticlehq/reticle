/**
 * An app that calls `connect()` itself sends its first HELLO without a project id, and the build
 * plugin's `connect({ projectId })` comes after. The session then kept the `.reticle` it was stamped
 * with at create, the origin bucket under `unmatched/`, for its whole life. A later id re-stamps it.
 */
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { EventType, MarkAnchorStrategy } from '@reticlehq/core';
import { removeTempDirSync } from './machine/temp-dir.test-helpers.js';
import { claimArtifactRoot, dropArtifactRootClaim } from './memory/project/root-claims.js';
import { Bridge } from './portal/bridge/bridge.js';
import { FakeBrowser, waitUntil } from './portal/bridge/bridge.test-harness.js';
import { attachJournal } from './wire-journal.js';
import { createNodeFileSystem } from './memory/project/fs/fs-port.js';

describe('a project id that arrives after the first hello', () => {
  let bridge: Bridge | undefined;
  afterEach(async () => {
    await bridge?.close();
  });

  it('shares marks across leases but keeps an unidentified tab out of the same daemon root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-project-'));
    onTestFinished(() => removeTempDirSync(dir));
    const reticleRoot = join(dir, '.reticle');
    mkdirSync(reticleRoot);
    bridge = new Bridge({ port: 0 });
    attachJournal(bridge, { fs: createNodeFileSystem(), reticleRoot, enabled: false });
    const port = await bridge.ready;
    const connect = async (id: string, claimed: boolean) => {
      if (claimed) {
        claimArtifactRoot(id, reticleRoot);
        onTestFinished(() => dropArtifactRootClaim(id));
      }
      const browser = new FakeBrowser(port, id);
      onTestFinished(() => browser.close());
      await browser.open();
      await waitUntil(() => bridge?.sessions.get(id)?.artifactRoot === reticleRoot);
      return browser;
    };
    const first = await connect('first-lease', true);
    first.emit(EventType.HUMAN_MARK, {
      note: 'check price',
      anchor: 'pay',
      strategy: MarkAnchorStrategy.TESTID,
    });
    await waitUntil(() => 1 === bridge?.sessions.get('first-lease')?.pendingMarkCount());
    const id = bridge.sessions.get('first-lease')?.pendingMarks()[0]?.id ?? '';
    await connect('guest', false);
    expect(bridge.sessions.get('guest')?.allMarks()).toEqual([]);
    expect(bridge.sessions.get('guest')?.resolveMark(id)).toBe(false);
    await connect('second-lease', true);
    expect(bridge.sessions.get('second-lease')?.resolveMark(id)).toBe(true);
    expect(bridge.sessions.get('first-lease')?.pendingMarkCount()).toBe(0);
  });

  it("moves the session's artifact root to the named project", async () => {
    bridge = new Bridge({ port: 0 });
    const reticleRoot = join(mkdtempSync(join(tmpdir(), 'late-project-')), '.reticle');
    attachJournal(bridge, { fs: createNodeFileSystem(), reticleRoot, enabled: false });
    const port = await bridge.ready;
    const browser = new FakeBrowser(port, 'late-root', false);
    await browser.open();
    await waitUntil(() => undefined !== bridge?.sessions.get('late-root')?.artifactRoot);
    const before = bridge.sessions.get('late-root')?.artifactRoot ?? '';
    expect(before).toContain(`${sep}origin-`);

    browser.reannounce({ projectId: 'shop' });
    await waitUntil(() => before !== bridge?.sessions.get('late-root')?.artifactRoot);

    expect(bridge.sessions.get('late-root')?.artifactRoot).toMatch(/shop$/);
    browser.close();
  });
});
