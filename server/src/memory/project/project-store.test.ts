import { removeTempDir } from '@/machine/temp-dir.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PROJECT_FILE_VERSION,
  PROJECT_ROUTE_CAP,
  PROJECT_RUN_CAP,
  ProjectReadError,
  RunKind,
  RunStatus,
  type RunRecord,
} from '@reticlehq/core';
import { ProjectStore } from './project-store.js';
import { reticleDirPaths } from './dir/reticle-dir.js';
import { createNodeFileSystem, type FileSystemPort } from './fs/fs-port.js';

const FROZEN = 1_700_000_000_000;
const frozenClock = { now: (): number => FROZEN };

const RUN: Omit<RunRecord, 'at'> = {
  kind: RunKind.FLOW_REPLAY,
  name: 'checkout',
  status: RunStatus.PASS,
  evidence: { driftSteps: 0 },
};

describe('ProjectStore — temp-dir filesystem, never touches the repo', () => {
  let root: string;
  let fs: FileSystemPort;
  let store: ProjectStore;

  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reticle-proj-'));
    root = join(dir, '.reticle');
    fs = createNodeFileSystem();
    store = new ProjectStore(fs, root, frozenClock);
  });

  afterEach(async () => {
    await removeTempDir(join(root, '..'));
  });

  // ---- VALID ----

  it('1: recordRun then read round-trips, stamping `at` from the injected clock', async () => {
    await store.recordRun(RUN);
    const r = await store.read();
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.runs).toHaveLength(1);
    expect(r.file.runs[0]).toEqual({ ...RUN, at: FROZEN });
  });

  it('2: project.json is pretty-printed (2-space) + trailing newline', async () => {
    await store.recordRun(RUN);
    const text = await readFile(reticleDirPaths(root).project, 'utf8');
    expect(text).toContain('\n  "version"');
    expect(text.endsWith('}\n')).toBe(true);
    expect(() => {
      JSON.parse(text);
    }).not.toThrow();
  });

  it('3: runs stay chronological (append order), never sorted by name', async () => {
    await store.recordRun({ ...RUN, name: 'zeta' });
    await store.recordRun({ ...RUN, name: 'alpha' });
    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.runs.map((x) => x.name)).toEqual(['zeta', 'alpha']);
  });

  it('4: byte-stability — equal histories serialize identically regardless of build order', async () => {
    const storeB = new ProjectStore(fs, join(root, '..', 'b', '.reticle'), frozenClock);
    await store.recordRun(RUN);
    await store.recordRun({ ...RUN, name: 'other', summary: 's' });
    await storeB.recordRun(RUN);
    await storeB.recordRun({ ...RUN, name: 'other', summary: 's' });
    const a = await readFile(reticleDirPaths(root).project, 'utf8');
    const b = await readFile(reticleDirPaths(join(root, '..', 'b', '.reticle')).project, 'utf8');
    expect(a).toBe(b);
  });

  it('5: lastRun returns the most-recent run for a name', async () => {
    await store.recordRun({ ...RUN, name: 'checkout', status: RunStatus.PASS });
    await store.recordRun({ ...RUN, name: 'login', status: RunStatus.FAIL });
    await store.recordRun({ ...RUN, name: 'checkout', status: RunStatus.DRIFT });
    const last = await store.lastRun('checkout');
    expect(last?.status).toBe(RunStatus.DRIFT);
  });

  // ---- TRUNCATION ----

  // 30s, matching test 7 below, and the reason is worth stating: when this timed out at 5s on the
  // Windows runner it did not merely fail itself — it failed test 7 too, with a baffling
  // "expected 226 to have length 225".
  //
  // `store` is a shared mutable binding and `recordRun` resolves it at CALL time. A timed-out test
  // keeps running its loop, so once beforeEach reassigns `store`, the stray writes land in the NEXT
  // test's store. One surplus iteration, one surplus run, one failure that looks like an off-by-one
  // in production pruning and is nothing of the kind.
  it('6: keeps at most PER_NAME most-recent runs of a single name', async () => {
    for (let i = 0; i < PROJECT_RUN_CAP.PER_NAME + 10; i += 1) {
      await store.recordRun({ ...RUN, name: 'checkout', summary: `r${i}` });
    }
    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.runs).toHaveLength(PROJECT_RUN_CAP.PER_NAME);
    // The OLDEST were dropped: newest summary survives, oldest does not.
    expect(r.file.runs.at(-1)?.summary).toBe(`r${PROJECT_RUN_CAP.PER_NAME + 9}`);
    expect(r.file.runs.some((x) => 'r0' === x.summary)).toBe(false);
  }, 30_000);

  /*
   * 120s, not 30s, and the reason is Windows CI rather than anything this test asserts.
   *
   * Each `recordRun` is a locked read-modify-write: read the file, parse it, append, cap, write it
   * back — plus a recursive `mkdir` that is a syscall even when the directory is already there. Over
   * TOTAL + 25 iterations that is ~675 filesystem operations against a file that grows to two
   * hundred records, so the bytes moved are O(n²). On this machine the whole FILE runs in 190ms. On
   * a Windows runner the same loop passed 30,000ms and was killed — a ratio north of 150x, which is
   * what a virus scanner reading every write of a growing file looks like.
   *
   * This is a BOUND, not a duration: nothing below asserts how long anything took. A broken eviction
   * rule still fails on the assertion, immediately, on every platform. The only thing a bigger
   * ceiling costs is how long a genuine hang takes to report.
   */
  it('7: keeps every distinct flow last-known-good even past TOTAL (durable local regression memory)', async () => {
    // One run each of many DISTINCT flows: each flow's latest (its only) run is its last-known-good and
    // must never be evicted by the TOTAL cap — that's what lets a fresh session answer "did my last run
    // of flow X pass?" locally, free.
    for (let i = 0; i < PROJECT_RUN_CAP.TOTAL + 25; i += 1) {
      await store.recordRun({ ...RUN, name: `flow-${i}` });
    }
    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.runs).toHaveLength(PROJECT_RUN_CAP.TOTAL + 25);
    expect(r.file.runs.some((x) => 'flow-0' === x.name)).toBe(true); // the oldest flow's LKG survives
    expect(r.file.runs.at(-1)?.name).toBe(`flow-${PROJECT_RUN_CAP.TOTAL + 24}`);
  }, 120_000);

  /*
   * 120s, not 30s, and the reason is Windows CI rather than anything this test asserts.
   *
   * Each `recordRun` is a locked read-modify-write: read the file, parse it, append, cap, write it
   * back — plus a recursive `mkdir` that is a syscall even when the directory is already there. Over
   * TOTAL + 25 iterations that is ~675 filesystem operations against a file that grows to two
   * hundred records, so the bytes moved are O(n²). On this machine the whole FILE runs in 190ms. On
   * a Windows runner the same loop passed 30,000ms and was killed — a ratio north of 150x, which is
   * what a virus scanner reading every write of a growing file looks like.
   *
   * This is a BOUND, not a duration: nothing below asserts how long anything took. A broken eviction
   * rule still fails on the assertion, immediately, on every platform. The only thing a bigger
   * ceiling costs is how long a genuine hang takes to report.
   */
  it('7b: a rarely-run flow keeps its last-known-good when busy flows fill the cap', async () => {
    await store.recordRun({ ...RUN, name: 'early' });
    // Four busy flows each hitting PER_NAME fills TOTAL with newer runs — under the old cap this evicted
    // `early` entirely; now its last-known-good is reserved first.
    for (const name of ['a', 'b', 'c', 'd']) {
      for (let i = 0; i < PROJECT_RUN_CAP.PER_NAME; i += 1) {
        await store.recordRun({ ...RUN, name });
      }
    }
    expect(await store.lastRun('early')).toBeDefined();
  }, 120_000);

  // ---- EDGE / INVALID ----

  it('8: read on missing file returns MISSING; lastRun returns undefined', async () => {
    const r = await store.read();
    expect(r).toEqual({ ok: false, reason: ProjectReadError.MISSING });
    expect(await store.lastRun('checkout')).toBeUndefined();
  });

  it('9: read on malformed JSON returns MALFORMED (no throw)', async () => {
    await fs.mkdir(root);
    await writeFile(reticleDirPaths(root).project, '{ not json', 'utf8');
    const r = await store.read();
    expect(r).toEqual({ ok: false, reason: ProjectReadError.MALFORMED });
  });

  it('10: recordRun self-heals a MALFORMED file (starts fresh, never wedges)', async () => {
    await fs.mkdir(root);
    await writeFile(reticleDirPaths(root).project, 'totally broken', 'utf8');
    await store.recordRun(RUN);
    const r = await store.read();
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.runs).toHaveLength(1);
    expect(r.file.runs[0]?.name).toBe('checkout');
  });

  it('11: read on valid JSON failing schema returns MALFORMED', async () => {
    await fs.mkdir(root);
    await writeFile(
      reticleDirPaths(root).project,
      '{"version":1,"runs":[{"kind":"flow_replay","name":"x"}]}',
      'utf8',
    );
    const r = await store.read();
    expect(r).toEqual({ ok: false, reason: ProjectReadError.MALFORMED });
  });

  it('12: concurrent recordRun calls all persist — no lost update (parallel flow_verify)', async () => {
    // Before the per-file lock, N concurrent read-append-write calls each read the same base and the
    // last save clobbered the rest, so a parallel suite recorded a fraction of its runs.
    const N = 20;
    await Promise.all(
      Array.from({ length: N }, (_v, i) => store.recordRun({ ...RUN, name: `flow-${String(i)}` })),
    );
    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.runs).toHaveLength(N);
    expect(new Set(r.file.runs.map((x) => x.name)).size).toBe(N); // every distinct run survived
  });

  it('13: recordRoutes unions and sorts routes while preserving learned flows and runs', async () => {
    await fs.mkdir(root);
    await writeFile(
      reticleDirPaths(root).project,
      JSON.stringify({
        version: PROJECT_FILE_VERSION,
        learned: { flows: ['checkout'], routes: ['/settings'] },
        runs: [{ ...RUN, at: FROZEN }],
      }),
      'utf8',
    );

    await store.recordRoutes(['/deployments', '/', '/settings']);

    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.learned).toEqual({
      flows: ['checkout'],
      routes: ['/', '/deployments', '/settings'],
    });
    expect(r.file.runs).toEqual([{ ...RUN, at: FROZEN }]);
  });

  it('14: recording no routes keeps learned absent rather than writing routes: []', async () => {
    await store.recordRun(RUN);
    await store.recordRoutes([]);

    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.learned).toBeUndefined();
    expect(await readFile(reticleDirPaths(root).project, 'utf8')).not.toContain('"routes"');
  });

  it('15: concurrent recordRoutes calls union without losing either session', async () => {
    await Promise.all([
      store.recordRoutes(['/compose', '/deployments']),
      store.recordRoutes(['/diagnostics', '/deployments']),
    ]);

    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.learned?.routes).toEqual(['/compose', '/deployments', '/diagnostics']);
  });

  it('16: caps learned routes while preserving the routes learned first', async () => {
    const routes = Array.from(
      { length: PROJECT_ROUTE_CAP + 25 },
      (_value, index) => `/route-${String(index).padStart(3, '0')}`,
    );

    await store.recordRoutes(routes);

    const r = await store.read();
    if (!r.ok) throw new Error('expected ok');
    expect(r.file.learned?.routes).toHaveLength(PROJECT_ROUTE_CAP);
    expect(r.file.learned?.routes).toContain('/route-000');
    expect(r.file.learned?.routes).not.toContain(`/route-${String(PROJECT_ROUTE_CAP)}`);
  });

  it('17: raiseObservability keeps the best observability, and a lower one does not replace it', async () => {
    await store.raiseObservability(90);
    expect(await store.bestObservability()).toEqual({ percent: 90, at: FROZEN });

    await store.raiseObservability(60);
    expect(await store.bestObservability()).toEqual({ percent: 90, at: FROZEN });

    await store.raiseObservability(95);
    expect(await store.bestObservability()).toEqual({ percent: 95, at: FROZEN });
  });

  it('18: recordRun and recordRoutes keep the best observability', async () => {
    await fs.mkdir(root);
    const bestObservability = { percent: 90, at: FROZEN };
    await writeFile(
      reticleDirPaths(root).project,
      JSON.stringify({ version: PROJECT_FILE_VERSION, learned: { bestObservability }, runs: [] }),
      'utf8',
    );

    await store.recordRun(RUN);
    await store.recordRoutes(['/settings']);

    const r = await store.read();
    if (!r.ok) {
      throw new Error('expected ok');
    }
    expect(r.file.learned).toEqual({ routes: ['/settings'], bestObservability });
    expect(r.file.runs).toHaveLength(1);
  });

  it('19: raiseObservability tracks best observability independently per route', async () => {
    await store.raiseObservability(100, '/settings');
    await store.raiseObservability(75, '/checkout');
    await store.raiseObservability(50, '/settings');

    expect(await store.bestObservability('/settings')).toEqual({ percent: 100, at: FROZEN });
    expect(await store.bestObservability('/checkout')).toEqual({ percent: 75, at: FROZEN });
    expect(await store.bestObservability('/unseen')).toBeUndefined();
  });

  it('20: recordRun and recordRoutes keep bestObservabilityByRoute sorted by route', async () => {
    await store.raiseObservability(100, '/settings');
    await store.raiseObservability(75, '/checkout');

    await store.recordRun(RUN);
    await store.recordRoutes(['/orders']);

    const r = await store.read();
    if (!r.ok) {
      throw new Error('expected ok');
    }
    expect(r.file.learned).toEqual({
      routes: ['/orders'],
      bestObservabilityByRoute: {
        '/checkout': { percent: 75, at: FROZEN },
        '/settings': { percent: 100, at: FROZEN },
      },
    });
    expect(Object.keys(r.file.learned?.bestObservabilityByRoute ?? {})).toEqual([
      '/checkout',
      '/settings',
    ]);
  });

  it('21: caps bestObservabilityByRoute at PROJECT_ROUTE_CAP while still raising existing routes', async () => {
    for (let i = 0; i < PROJECT_ROUTE_CAP; i += 1) {
      await store.raiseObservability(50, `/route-${String(i).padStart(3, '0')}`);
    }

    await store.raiseObservability(90, '/route-overflow');
    expect(await store.bestObservability('/route-overflow')).toBeUndefined();

    await store.raiseObservability(85, '/route-000');
    expect(await store.bestObservability('/route-000')).toEqual({ percent: 85, at: FROZEN });

    const r = await store.read();
    expect(r.ok).toBe(true);
    if (!r.ok) {
      throw new Error('expected ok');
    }
    expect(Object.keys(r.file.learned?.bestObservabilityByRoute ?? {})).toHaveLength(
      PROJECT_ROUTE_CAP,
    );
    expect(r.file.learned?.bestObservabilityByRoute?.['/route-overflow']).toBeUndefined();
    expect(r.file.learned?.bestObservabilityByRoute?.['/route-000']).toEqual({
      percent: 85,
      at: FROZEN,
    });
  });
});
