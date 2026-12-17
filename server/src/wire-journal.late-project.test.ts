/**
 * An app that calls `connect()` itself sends its first HELLO without a project id, and the build
 * plugin's `connect({ projectId })` comes after. The session then kept the `.reticle` it was stamped
 * with at create, the origin bucket under `unmatched/`, for its whole life. A later id re-stamps it.
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { EventType, MarkAnchorStrategy, MarkStatus, ReticleDir } from '@reticlehq/core';
import { removeTempDirSync } from './machine/temp-dir.test-helpers.js';
import { claimArtifactRoot, dropArtifactRootClaim } from './memory/project/root-claims.js';
import { openProjectReviews, type NotesFile } from './portal/session/human/notes-ledger.js';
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
    const guest = await connect('guest', false);
    expect(bridge.sessions.get('guest')?.allMarks()).toEqual([]);
    expect(bridge.sessions.get('guest')?.resolveMark(id)).toBe(false);
    guest.emit(EventType.HUMAN_MARK, {
      note: 'guest note',
      anchor: 'pay',
      strategy: MarkAnchorStrategy.TESTID,
    });
    await waitUntil(() => 1 === bridge?.sessions.get('guest')?.pendingMarkCount());
    const notes = JSON.parse(
      readFileSync(join(reticleRoot, ReticleDir.NOTES_FILE), 'utf8'),
    ) as NotesFile;
    expect(Object.values(notes.notes)).toContainEqual(
      expect.objectContaining({ note: 'guest note', status: MarkStatus.PENDING }),
    );
    expect(openProjectReviews(reticleRoot).all()).toEqual([
      expect.objectContaining({ note: 'check price' }),
    ]);
    await connect('second-lease', true);
    expect(bridge.sessions.get('second-lease')?.resolveMark(id)).toBe(true);
    expect(bridge.sessions.get('first-lease')?.pendingMarkCount()).toBe(0);
  });

  it('carries marks to a project named after the first hello', async () => {
    bridge = new Bridge({ port: 0 });
    const dir = mkdtempSync(join(tmpdir(), 'late-project-'));
    vi.stubEnv('HOME', dir);
    onTestFinished(() => {
      vi.unstubAllEnvs();
      removeTempDirSync(dir);
    });
    const reticleRoot = join(dir, '.reticle');
    attachJournal(bridge, { fs: createNodeFileSystem(), reticleRoot, enabled: false });
    const port = await bridge.ready;
    const browser = new FakeBrowser(port, 'late-root', false);
    onTestFinished(() => browser.close());
    await browser.open();
    await waitUntil(() => undefined !== bridge?.sessions.get('late-root')?.artifactRoot);
    const before = bridge.sessions.get('late-root')?.artifactRoot ?? '';
    expect(before).toContain(`${sep}origin-`);

    for (const note of ['keep this pending', 'already resolved']) {
      browser.emit(EventType.HUMAN_MARK, {
        note,
        anchor: 'pay',
        strategy: MarkAnchorStrategy.TESTID,
      });
    }
    await waitUntil(() => 2 === bridge?.sessions.get('late-root')?.pendingMarkCount());
    const session = bridge.sessions.get('late-root');
    const oldId = session?.pendingMarks()[0]?.id ?? '';
    expect(session?.resolveMark(session.pendingMarks()[1]?.id ?? '')).toBe(true);

    browser.reannounce({ projectId: 'shop' });
    await waitUntil(() => before !== bridge?.sessions.get('late-root')?.artifactRoot);

    expect(bridge.sessions.get('late-root')?.artifactRoot).toMatch(/shop$/);
    expect(session?.allMarks()).toEqual([
      expect.objectContaining({ note: 'keep this pending', status: MarkStatus.PENDING }),
      expect.objectContaining({ note: 'already resolved', status: MarkStatus.RESOLVED }),
    ]);
    const projectRoot = session?.artifactRoot ?? '';
    expect(openProjectReviews(projectRoot).all()).toEqual(
      session?.allMarks().map((mark) => ({
        ...mark,
        at: 0,
      })),
    );
    expect(session?.findMark(oldId)?.note).toBe('keep this pending');
    expect(session?.resolveMark(oldId)).toBe(true);
  });
});
