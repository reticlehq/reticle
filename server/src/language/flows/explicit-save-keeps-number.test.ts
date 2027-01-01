/**
 * A flow that an agent saves on purpose keeps the number it checked.
 *
 * Reported from the field (#2469): an agent proved `"3 results"` and saved the flow with
 * `reticle_flow_save`. The save made the check word-level, so the flow held `"results"` with any
 * number. The app then showed `"2 results"` and the replay passed. An agent that names a flow and
 * saves it has declared its checks, so the save must keep them as written. Only a drive that
 * Reticle saves by itself is made word-level, because nobody chose its counts as a claim.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PredicateKind, QueryBy, ReticleTool, type FlowFile } from '@reticlehq/core';
import { removeTempDir } from '@/machine/temp-dir.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { FlowStore } from './flows.js';
import { Replayable } from './flow-replayable.js';
import type { RecordedStep } from './recording/tape/recordings.js';

const COUNT = { kind: PredicateKind.TEXT, contains: '3 results' } as const;
const steps: RecordedStep[] = [
  {
    tool: ReticleTool.ACT,
    args: { by: QueryBy.TESTID, value: 'filter-open', action: 'click', args: {} },
    stable: true,
    page: '/issues',
    expect: COUNT,
  },
];
const program = (name: string) => ({ name, version: 1, steps, startPath: '/issues' });

describe('a text check that holds a number', () => {
  let dir: string;
  let store: FlowStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-explicit-save-'));
    store = new FlowStore(createNodeFileSystem(), join(dir, '.reticle'), { now: () => 1 });
  });
  afterEach(async () => {
    await removeTempDir(dir);
  });

  const load = async (name: string): Promise<FlowFile> => {
    const res = await store.load(name);
    if (!res.ok) {
      throw new Error(`${name}: ${res.code}`);
    }
    return res.value;
  };

  it('stays as written in a flow the agent saved on purpose', async () => {
    const res = await store.save(program('filter-count'));
    if (!res.ok) {
      throw new Error(res.code);
    }
    expect((await load('filter-count')).steps[0]?.expect).toEqual(COUNT);
    // The number is live data, and the save says so. Nothing was made word-level.
    expect(res.value.replayability?.status).toBe(Replayable.DATA_BOUND);
    expect(res.value.replayability?.why?.join(' ')).toContain("'3 results'");
    expect(res.value.replayability?.relaxed).toBeUndefined();
  });

  it('is made word-level in a drive that Reticle saved by itself, and the save names it', async () => {
    const res = await store.saveJourney(program('drive-filter'), undefined, 'drive-');
    if (!res.ok) {
      throw new Error(res.code);
    }
    const saved = await load(res.value.name);
    expect(saved.steps[0]?.expect).toMatchObject({ kind: PredicateKind.TEXT, contains: 'results' });
    expect(res.value.replayability?.relaxed?.join(' ')).toMatch(/with any number/);
  });
});
