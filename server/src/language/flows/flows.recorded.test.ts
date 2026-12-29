import { removeTempDir } from '@/machine/temp-dir.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ProjectId,
  asProjectId,
  ActionType,
  AnchorKind,
  EventType,
  COMPARE_FLOW_FILE_VERSION,
  FLOW_FILE_VERSION,
  FlowErrorCode,
  REDACTED_VALUE,
  RecordedSaveError,
  type CommandResult,
  type FlowFile,
  type ReticleEvent,
} from '@reticlehq/core';
import { createNodeFileSystem, type FileSystemPort } from '@/memory/project/fs/fs-port.js';
import { FlowStore, REDACTED_FILL } from './flows.js';
import { SECRET_NAME_ARG } from './fields/flow-secret-field.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { AnnotationStore } from './stores/annotation-store.js';
import { FLOW_TOOLS } from './flow-tools.js';
import { ReticleTool } from '@reticlehq/core';
import { BaselineStore } from '@/memory/project/baselines.js';
import { RecordingStore } from './recording/tape/recordings.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import type { ToolDeps } from '@/surface/tools/tools.js';

const FROZEN = 1234;
const clock = { now: (): number => FROZEN };

function flowFile(name: string, steps: FlowFile['steps']): FlowFile {
  return { version: FLOW_FILE_VERSION, name, createdAt: FROZEN, steps };
}

function clickStep(testid: string): FlowFile['steps'][number] {
  return {
    tool: ReticleTool.ACT,
    anchor: { kind: AnchorKind.TESTID, value: testid },
    action: ActionType.CLICK,
    args: {},
  };
}

function recordedEvent(name: string, flow: FlowFile): ReticleEvent {
  return { t: 1, type: EventType.FLOW_RECORDED, sessionId: 's', data: { name, flow } };
}

describe('FlowStore.saveFlow — temp-dir fs', () => {
  let root: string;
  let fs: FileSystemPort;
  let store: FlowStore;

  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reticle-recorded-'));
    root = join(dir, '.reticle');
    fs = createNodeFileSystem();
    store = new FlowStore(fs, root, clock);
  });

  afterEach(async () => {
    await removeTempDir(join(root, '..'));
  });

  it('saveFlow writes a valid FlowFile and round-trips via load', async () => {
    const flow = flowFile('checkout', [clickStep('pay'), clickStep('confirm')]);
    const saved = await store.saveFlow(flow);
    // toMatchObject, not toEqual: a save with no declared intent now also carries the `intentGap`
    // nudge, and these specs are about the summary's counts.
    expect(saved).toMatchObject({
      ok: true,
      value: { name: 'checkout', stepCount: 2, degraded: 0, empty: false },
    });
    const loaded = await store.load('checkout');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error('expected ok');
    }
    expect(loaded.value.steps).toHaveLength(2);
    expect(loaded.value.steps[0]?.anchor).toEqual({ kind: AnchorKind.TESTID, value: 'pay' });
  });

  it('saveFlow stamps a flow that compares past what an older reader knew, and only that flow', async () => {
    const compareStep = {
      ...clickStep('refund'),
      expect: {
        kind: 'compare',
        left: { from: 'text', scope: '#refunded' },
        right: { from: 'net', urlContains: '/api/refund', path: 'refunded' },
      },
    } as unknown as FlowFile['steps'][number];
    await store.saveFlow(flowFile('refund', [compareStep]));
    await store.saveFlow(flowFile('checkout', [clickStep('pay')]));
    const onDisk = async (name: string): Promise<unknown> =>
      (JSON.parse(await fs.readFile(join(root, 'flows', `${name}.json`))) as { version: unknown })
        .version;
    expect(await onDisk('refund')).toBe(COMPARE_FLOW_FILE_VERSION);
    expect(await onDisk('checkout')).toBe(FLOW_FILE_VERSION);
    const loaded = await store.load('refund');
    expect(loaded.ok).toBe(true);
  });

  it.each([
    ['in clear', 'user-pin', '1234', 'RETICLE_SECRET_USER_PIN'],
    ['redacted', 'user-pin', REDACTED_VALUE, 'RETICLE_SECRET_USER_PIN'],
    [
      'redacted, on a field whose test id does not say so',
      'field-3',
      REDACTED_VALUE,
      'RETICLE_SECRET_FIELD_3',
    ],
  ])(
    'saveFlow names the variable of a secret the page sent %s',
    async (_how, testid, value, variable) => {
      const fill = { ...clickStep(testid), action: ActionType.FILL, args: { value } };
      await store.saveFlow(flowFile('unlock', [fill]));
      const loaded = await store.load('unlock');
      if (!loaded.ok) {
        throw new Error('expected ok');
      }
      expect(loaded.value.steps[0]?.args).toEqual({
        value: REDACTED_FILL,
        [SECRET_NAME_ARG]: variable,
      });
    },
  );

  it('saveFlow rejects an unsafe name (no file written)', async () => {
    const flow = flowFile('../escape', [clickStep('pay')]);
    const saved = await store.saveFlow(flow);
    expect(saved).toEqual({ ok: false, code: FlowErrorCode.INVALID_NAME });
    expect(await store.list()).toEqual([]);
  });

  it('saveFlow of a flow with an unrecognized expect key is rejected, naming the key', async () => {
    // `allOf` is a SUPPORTED spelling — a saved step may carry the same grammar act_and_wait
    // writes — so the unrecognized key here is a typo of a real one, which is the case that used to
    // be stripped in silence and replay green having proven nothing.
    const malformed = {
      version: FLOW_FILE_VERSION,
      name: 'checkout',
      createdAt: FROZEN,
      steps: [{ ...clickStep('pay'), expect: { signal: 'x', signl: 'typo' } }],
    };
    // `as unknown as` and not `as FlowFile`: the fixture is deliberately NOT a FlowFile, and since
    // `expect` became a `Predicate` the compiler can say so. The cast is the test's subject — a
    // codemod once 'fixed' this literal into a valid one and left the refusal proving nothing.
    const saved = await store.saveFlow(malformed as unknown as FlowFile);
    expect(saved.ok).toBe(false);
    if (saved.ok) {
      return;
    }
    expect(saved.code).toBe(FlowErrorCode.PARSE_FAILED);
    expect(saved.detail ?? '').toContain('signl');
    expect(await store.list()).toEqual([]);
  });

  it('saveFlow of an empty-steps flow → empty:true, still written', async () => {
    const flow = flowFile('empty', []);
    const saved = await store.saveFlow(flow);
    // toMatchObject, not toEqual: a save with no declared intent now also carries the `intentGap`
    // nudge, and these specs are about the summary's counts.
    expect(saved).toMatchObject({
      ok: true,
      value: { name: 'empty', stepCount: 0, degraded: 0, empty: true },
    });
    expect(await store.list()).toEqual(['empty']);
  });
});

// ---- reticle_flow_save_recorded handler ----

function fakeDeps(store: FlowStore, events: ReticleEvent[], projectId?: ProjectId): ToolDeps {
  const command = (): Promise<CommandResult> =>
    Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result: {} });
  const session: Partial<Session> = { id: 'demo', projectId, command, eventsSince: () => events };
  const sessions: Partial<SessionManager> = { resolve: () => session as Session };
  return {
    sessions: sessions as SessionManager,
    baselines: new BaselineStore(),
    recordings: new RecordingStore(),
    flows: store,
    project: new ProjectStore(createNodeFileSystem(), '/virtual/.reticle', { now: () => FROZEN }),
    annotations: new AnnotationStore(),
    fs: createNodeFileSystem(),
    reticleRoot: '/virtual/.reticle',
    now: () => FROZEN,
  };
}

function recordedTool() {
  const t = FLOW_TOOLS.find((x) => x.name === ReticleTool.FLOW_SAVE_RECORDED);
  if (t === undefined) {
    throw new Error('no reticle_flow_save_recorded tool');
  }
  return t;
}

describe('reticle_flow_save_recorded handler', () => {
  let root: string;
  let store: FlowStore;

  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reticle-recorded-tool-'));
    root = join(dir, '.reticle');
    store = new FlowStore(createNodeFileSystem(), root, clock);
  });

  afterEach(async () => {
    await removeTempDir(join(root, '..'));
  });

  it('reads the LAST FLOW_RECORDED event and persists it', async () => {
    const first = recordedEvent('first', flowFile('first', [clickStep('a')]));
    const last = recordedEvent('second', flowFile('second', [clickStep('b'), clickStep('c')]));
    const deps = fakeDeps(store, [first, last]);
    const res = (await recordedTool().handler(deps, {})) as { name: string; stepCount: number };
    expect(res.name).toBe('second');
    expect(res.stepCount).toBe(2);
    expect(await store.list()).toEqual(['second']);
  });

  it("stamps the saved flow with the session's projectId (scopes it to this app)", async () => {
    const ev = recordedEvent('scoped', flowFile('scoped', [clickStep('a')]));
    const deps = fakeDeps(store, [ev], asProjectId('demo-app-abc123'));
    await recordedTool().handler(deps, {});
    const loaded = await store.load('scoped', asProjectId('demo-app-abc123'));
    expect(loaded.ok && loaded.value.projectId).toBe('demo-app-abc123');
  });

  it('leaves projectId unset when the session has none (legacy/global back-compat)', async () => {
    const ev = recordedEvent('global', flowFile('global', [clickStep('a')]));
    await recordedTool().handler(fakeDeps(store, [ev]), {});
    const loaded = await store.load('global');
    expect(loaded.ok && loaded.value.projectId).toBeUndefined();
  });

  it('no FLOW_RECORDED in the buffer → { code: NO_RECORDED_FLOW }, nothing written', async () => {
    const deps = fakeDeps(store, []);
    const res = (await recordedTool().handler(deps, {})) as { code: string };
    expect(res.code).toBe(RecordedSaveError.NO_RECORDED_FLOW);
    expect(await store.list()).toEqual([]);
  });

  it('malformed FLOW_RECORDED data → NO_RECORDED_FLOW (never throws)', async () => {
    const bad: ReticleEvent = {
      t: 1,
      type: EventType.FLOW_RECORDED,
      sessionId: 's',
      data: { name: 'x', flow: { not: 'a flow' } },
    };
    const deps = fakeDeps(store, [bad]);
    const res = (await recordedTool().handler(deps, {})) as { code: string };
    expect(res.code).toBe(RecordedSaveError.NO_RECORDED_FLOW);
    expect(await store.list()).toEqual([]);
  });

  it('name arg overrides the recorded flow name', async () => {
    const ev = recordedEvent('original', flowFile('original', [clickStep('a')]));
    const deps = fakeDeps(store, [ev]);
    const res = (await recordedTool().handler(deps, { flowName: 'renamed' })) as {
      name: string;
    };
    expect(res.name).toBe('renamed');
    expect(await store.list()).toEqual(['renamed']);
  });
});
