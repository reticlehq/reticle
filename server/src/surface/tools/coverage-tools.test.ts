import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  InstrumentationGapKind,
  instrumentationGap,
  type InstrumentationGap,
} from '@reticlehq/core/artifacts';
import { removeTempDir } from '@/machine/temp-dir.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { createFakeSession } from '@/portal/session/fake-session.js';
import { buildCoverageTools, parseControls } from './coverage-tools.js';
import type { ToolDeps } from './tool-kit.js';

const TREE = [
  '- main',
  '  - heading "Electron todos" (ref=e6)',
  '  - textbox "New todo" (ref=e7)',
  '  - button "Add" (ref=e8)',
  '  - list',
  '    - listitem "Wire Reticle in" (ref=e4)',
  '      - button "Archive" (ref=e9)',
  '  - button "Break something" (ref=e11)',
].join('\n');

describe('parseControls — the denominator for coverage', () => {
  it('finds every ref in the tree, with its label', () => {
    const controls = parseControls(TREE);
    expect(controls.map((c) => c.ref)).toEqual(['e6', 'e7', 'e8', 'e4', 'e9', 'e11']);
    expect(controls[2]).toEqual({ ref: 'e8', label: 'button "Add"' });
  });

  it('preserves document order, so the untouched list reads top-to-bottom', () => {
    expect(parseControls(TREE)[0]?.ref).toBe('e6');
  });

  it('counts a ref only once even if it appears twice', () => {
    const refs = parseControls(`${TREE}\n  - button "Add" (ref=e8)`).map((c) => c.ref);
    expect(new Set(refs).size).toBe(refs.length);
  });

  /**
   * The denominator must never be UNDER-counted. A ref this parser fails to shape into a labelled
   * control still has to appear, because dropping it would silently shrink `total` and inflate the
   * exercised fraction — the one direction of error that reports better coverage than reality.
   */
  it('still counts a ref on a line it cannot label', () => {
    const controls = parseControls('  <weird formatting> (ref=e99)');
    expect(controls.map((c) => c.ref)).toContain('e99');
  });

  it('returns nothing for a tree with no refs', () => {
    expect(parseControls('- main\n  - paragraph')).toEqual([]);
  });
});

/**
 * Two internal instruments used to ride on this answer: whether `reticle_context`/`reticle_intent`
 * were used, and which tools the session called. Neither was the agent's business, both cost tokens
 * on every call, and the call counts reset on a page reload, so the answer listed a tool as never
 * called after the agent had called it several times. The answer is the agent's, so it carries
 * only what tells the agent whether it is done.
 */
describe('reticle_coverage answers the agent, not the maintainers', () => {
  it('declares no internal usage instrument in its output', () => {
    const [tool] = buildCoverageTools();
    const keys = Object.keys(tool?.outputSchema ?? {});
    expect(keys).toContain('untouched');
    expect(keys).not.toContain('featureUse');
    expect(keys).not.toContain('toolHitRate');
  });
});

/**
 * The drop is measured against a best that an EARLIER run stored, so these runs share a real
 * `project.json` and nothing else. A stubbed store hid that the best never reached the disk.
 */
describe('reticle_coverage reports a drop in observability across runs', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-coverage-'));
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  /** One run: a new session and a new store that drove `driven`, with a gap on each of `gapped`. */
  async function coverageOf(
    driven: string[],
    gapped: string[] = [],
    url = 'http://localhost/',
  ): Promise<unknown> {
    const fs = createNodeFileSystem();
    const reticleRoot = join(dir, '.reticle');
    const session = createFakeSession(
      {
        command: () =>
          Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result: { tree: TREE } }),
        actedRefs: () => new Set(driven),
      },
      { url },
    );
    session.gaps.note(
      gapped.map((ref): InstrumentationGap =>
        instrumentationGap(InstrumentationGapKind.NO_SOURCE_MAPPING, 'no source', 'cost', {
          ref,
        }),
      ),
    );
    const deps = {
      sessions: { resolve: () => session },
      fs,
      reticleRoot,
      project: new ProjectStore(fs, reticleRoot, { now: () => 1 }),
      now: () => 1,
    } as unknown as ToolDeps;
    const [tool] = buildCoverageTools();
    return tool?.handler(deps, {});
  }

  it('compares a run with the best an earlier run reached', async () => {
    expect(await coverageOf(['e7', 'e8', 'e9', 'e11'])).not.toHaveProperty(
      'observabilityRegressed',
    );

    expect(await coverageOf(['e7', 'e8', 'e9', 'e11'], ['e8'])).toMatchObject({
      observabilityRegressed: { was: 100, now: 75 },
    });
  });

  it('does not take a run that is too small to compare as the best', async () => {
    await coverageOf(['e8']);

    expect(await coverageOf(['e7', 'e8', 'e9', 'e11'], ['e8'])).not.toHaveProperty(
      'observabilityRegressed',
    );
  });

  it('does not warn on a route because another route reached a higher observability', async () => {
    await coverageOf(['e7', 'e8', 'e9', 'e11'], [], 'http://localhost/settings');

    expect(
      await coverageOf(['e7', 'e8', 'e9', 'e11'], ['e8'], 'http://localhost/checkout'),
    ).not.toHaveProperty('observabilityRegressed');

    expect(
      await coverageOf(['e7', 'e8', 'e9', 'e11'], ['e8'], 'http://localhost/settings'),
    ).toMatchObject({
      observabilityRegressed: { was: 100, now: 75 },
    });
  });
});
