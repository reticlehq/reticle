import { removeTempDir } from '@/machine/temp-dir.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asFlowName,
  ActionType,
  AnchorKind,
  DANGEROUS_ACTION_CONFIRM_ARG,
  DIALOG_CONSENT_ARG,
  EventType,
  FLOW_FILE_VERSION,
  FlowErrorCode,
  IntentState,
  PredicateKind,
  ReticleCommand,
  QueryBy,
  ReplayStatus,
  RunKind,
  RunStatus,
  type CommandResult,
  type FlowFile,
  type FlowReplayResult,
  type ReticleEvent,
} from '@reticlehq/core';
import { REDACTED_FILL } from './fields/flow-secret-field.js';
import { IntentStore } from '@/memory/intent/intent-store.js';
import { FlowAssertionGrade } from './flow-classify.js';
import { TOOLS, type ToolDeps } from '@/surface/tools/tools.js';
import { buildSuiteVerdict } from './decision.js';
import { ReticleTool } from '@reticlehq/core';
import { BaselineStore } from '@/memory/project/baselines.js';
import { RecordingStore } from './recording/tape/recordings.js';
import { FlowStore, type FlowAnnotations } from './flows.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { AnnotationStore } from './stores/annotation-store.js';
import { createNodeFileSystem, type FileSystemPort } from '@/memory/project/fs/fs-port.js';
import { flowDir, flowPath } from '@/memory/project/dir/reticle-dir.js';
import { asRecord, asString } from '@reticlehq/core';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import type { CompiledProgram, RecordedStep } from './recording/tape/recordings.js';

const clock = { now: (): number => 1234 };

interface ScriptedSessionOptions {
  onNavigate?: () => void;
  actOk?: boolean;
  actArgs?: Record<string, unknown>[];
}

/** A session whose QUERY answers from a per-testid script and whose ACT is configurable. */
function scriptedSession(
  queryScript: (testid: string) => unknown,
  options: ScriptedSessionOptions = {},
): Partial<Session> {
  const command = (name: string, args: Record<string, unknown> = {}): Promise<CommandResult> => {
    if (name === ReticleCommand.NAVIGATE && options.onNavigate !== undefined) {
      options.onNavigate();
      return Promise.resolve({ kind: 'command_result', id: 'n', ok: true, result: { ok: true } });
    }
    if (name === ReticleCommand.QUERY) {
      return Promise.resolve({
        kind: 'command_result',
        id: 'q',
        ok: true,
        result: queryScript(asString(args['value']) ?? ''),
      });
    }
    if (name === ReticleCommand.ACT) {
      options.actArgs?.push(asRecord(args['args']));
      const ok = options.actOk ?? true;
      return Promise.resolve({
        kind: 'command_result',
        id: 'a',
        ok,
        result: {},
        ...(ok ? {} : { error: 'act failed' }),
      });
    }
    return Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result: {} });
  };
  return {
    id: 'demo',
    command,
    eventsSince: () => [],
    onEvent: () => () => undefined,
    elapsed: () => 0,
  };
}

function fakeDeps(
  fs: FileSystemPort,
  root: string,
  session: Partial<Session>,
  recordings = new RecordingStore(),
): ToolDeps {
  const sessions: Partial<SessionManager> = { resolve: () => session as Session };
  return {
    sessions: sessions as SessionManager,
    baselines: new BaselineStore(),
    recordings,
    flows: new FlowStore(fs, root, clock),
    project: new ProjectStore(fs, root, clock),
    annotations: new AnnotationStore(),
    fs,
    reticleRoot: root,
    now: clock.now,
  };
}

function tool(name: string): (typeof TOOLS)[number] {
  const t = TOOLS.find((x) => x.name === name);
  if (t === undefined) {
    throw new Error(`no tool ${name}`);
  }
  return t;
}

function program(name: string, steps: RecordedStep[]): CompiledProgram {
  return { name, version: 1, steps };
}

function actStep(value: string): RecordedStep {
  return {
    tool: ReticleTool.ACT,
    stable: true,
    args: { by: QueryBy.TESTID, value, action: ActionType.CLICK, args: {} },
  };
}

describe('reticle_flow_replay handler — temp dir, never touches the repo', () => {
  let dir: string;
  let root: string;
  let fs: FileSystemPort;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-replay-'));
    root = join(dir, '.reticle');
    fs = createNodeFileSystem();
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  async function saveFlow(name: string, steps: RecordedStep[]): Promise<void> {
    const store = new FlowStore(fs, root, clock);
    const res = await store.save(program(name, steps));
    if (!res.ok) {
      throw new Error(`save failed: ${res.code}`);
    }
  }

  it('A: a flow whose testids all resolve replays with status ok', async () => {
    await saveFlow('green', [actStep('chat-send'), actStep('chat-input')]);
    const session = scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }));
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'green',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.OK);
    expect(res.name).toBe('green');
    expect(res.steps).toHaveLength(2);
    expect(res.steps.every((s) => s.ok)).toBe(true);
  });

  it('B: a flow with one renamed testid returns status drift with a computed nearest', async () => {
    await saveFlow('renamed', [actStep('chat-send')]);
    const session = scriptedSession(() => ({
      elements: [],
      hint: {
        route: '/',
        presentTestids: ['chat-submit', 'sidebar-toggle'],
        knownEmptyState: false,
      },
    }));
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'renamed',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.DRIFT);
    expect(res.steps.at(-1)?.drift?.nearest).toBe('chat-submit');
    expect(res.steps.at(-1)?.drift?.reason).toBe('testid "chat-send" not found');
  });

  it('ends with the Reticle result block: one flow replayed, decided as the run is', async () => {
    await saveFlow('drifted', [actStep('chat-send')]);
    // A rename (one close survivor) stays drift. A control with no survivor is not reached.
    const session = scriptedSession(() => ({
      elements: [],
      hint: { route: '/', presentTestids: ['chat-submit'], knownEmptyState: false },
    }));
    const res = asRecord(
      await tool(ReticleTool.FLOW_REPLAY).handler(fakeDeps(fs, root, session), {
        flowName: 'drifted',
      }),
    );
    const block = asString(res['reticleResult']) ?? '';
    expect(block).toMatch(/^\*\*Reticle result: failed\*\*/);
    expect(block).toContain('- Did not hold: drifted');
    expect(block).toContain('1 flow replayed');
    // The block summarises; the verdict and its evidence stay on the answer itself.
    expect(res['status']).toBe(ReplayStatus.DRIFT);
    expect(Array.isArray(res['steps'])).toBe(true);
    expect(block.split('\n').length).toBeLessThanOrEqual(5);
  });

  it('C: a missing flow file returns a structured error envelope (no throw)', async () => {
    const session = scriptedSession(() => ({ elements: [] }));
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'nope',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.ERROR);
    expect(res.error?.code).toBe(FlowErrorCode.NOT_FOUND);
    expect(res.steps).toHaveLength(0);
  });

  it('D: a corrupt flow file returns status error with a parse-failed code', async () => {
    await fs.mkdir(join(root, 'flows'));
    await fs.writeFile(flowPath(root, asFlowName('bad')), '{ not: a flow');
    const session = scriptedSession(() => ({ elements: [] }));
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'bad',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.ERROR);
    expect(res.error?.code).toBe(FlowErrorCode.PARSE_FAILED);
    expect(res.steps).toHaveLength(0);
  });

  it('a flow with an unrecognized expect key surfaces the flow, step, and key in the error message', async () => {
    await fs.mkdir(join(root, 'flows'));
    await fs.writeFile(
      flowPath(root, asFlowName('bad-expect')),
      JSON.stringify({
        version: FLOW_FILE_VERSION,
        name: 'bad-expect',
        createdAt: 1,
        steps: [
          {
            tool: 'reticle_act',
            anchor: { kind: AnchorKind.TESTID, value: 'submit' },
            expect: { signal: 'x', signl: 'typo' },
          },
        ],
      }),
    );
    const session = scriptedSession(() => ({ elements: [] }));
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'bad-expect',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.ERROR);
    expect(res.error?.code).toBe(FlowErrorCode.PARSE_FAILED);
    // The flow name is the caller's own argument, so the message spends its words on the part the
    // caller does NOT have: which step, and which key.
    expect(res.error?.message).toContain('step 0');
    expect(res.error?.message).toContain('signl');
  });

  it('E: an invalid flow name returns a structured error (no path escape)', async () => {
    const session = scriptedSession(() => ({ elements: [] }));
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: '../escape',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.ERROR);
    expect(res.error?.code).toBe(FlowErrorCode.INVALID_NAME);
  });

  // ---- every replay records a run to .reticle/project.json ----

  it('F: an ok replay auto-records a pass run with mapped status + driftSteps:0', async () => {
    await saveFlow('green', [actStep('chat-send')]);
    const session = scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }));
    const deps = fakeDeps(fs, root, session);

    await tool(ReticleTool.FLOW_REPLAY).handler(deps, { flowName: 'green' });
    const history = await deps.project.read();
    expect(history.ok).toBe(true);
    if (!history.ok) {
      throw new Error('expected history');
    }
    expect(history.file.runs).toHaveLength(1);
    expect(history.file.runs[0]).toMatchObject({
      kind: RunKind.FLOW_REPLAY,
      name: 'green',
      status: RunStatus.PASS,
      evidence: { driftSteps: 0 },
    });
  });

  it('G: the missing-flow ERROR early-return also records an error run', async () => {
    const session = scriptedSession(() => ({ elements: [] }));
    const deps = fakeDeps(fs, root, session);

    await tool(ReticleTool.FLOW_REPLAY).handler(deps, { flowName: 'nope' });
    const last = await deps.project.lastRun('nope');
    expect(last?.status).toBe(RunStatus.ERROR);
    expect(last?.kind).toBe(RunKind.FLOW_REPLAY);
  });

  it('H: an action failure is an error, not selector drift', async () => {
    await saveFlow('action-fails', [actStep('chat-send')]);
    const session = scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }), {
      actOk: false,
    });
    const deps = fakeDeps(fs, root, session);

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'action-fails',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.ERROR);
    expect(res.steps[0]).toMatchObject({ ok: false, error: 'act failed' });
    expect(res.error).toEqual({ code: ReplayStatus.ERROR, message: 'act failed' });

    const last = await deps.project.lastRun('action-fails');
    expect(last?.status).toBe(RunStatus.ERROR);
    expect(last?.evidence).toMatchObject({ driftSteps: 0 });
  });

  it('I: destructive-action confirmation is scoped to the current replay invocation', async () => {
    await saveFlow('dangerous', [actStep('delete-account')]);
    const actArgs: Record<string, unknown>[] = [];
    const session = scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }), {
      actArgs,
    });
    const deps = fakeDeps(fs, root, session);

    await tool(ReticleTool.FLOW_REPLAY).handler(deps, { flowName: 'dangerous' });
    await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'dangerous',
      confirmDangerous: true,
    });

    expect(actArgs[0]).not.toHaveProperty(DANGEROUS_ACTION_CONFIRM_ARG);
    expect(actArgs[1]).toMatchObject({ [DANGEROUS_ACTION_CONFIRM_ARG]: true });
  });

  // #2167 review: a replay presses with its own confirmDangerous, but never says yes to the app's
  // confirm(), even when the recorded step carried a consent. A flow recorded with the confirm
  // declined replays the same path.
  it('J: a replay never sends the consent to a confirm(), flag or not', async () => {
    const step = actStep('delete-account');
    step.args = {
      ...step.args,
      args: { [DANGEROUS_ACTION_CONFIRM_ARG]: true, [DIALOG_CONSENT_ARG]: true },
    };
    await saveFlow('consented', [step]);
    const actArgs: Record<string, unknown>[] = [];
    const session = scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }), {
      actArgs,
    });
    const deps = fakeDeps(fs, root, session);

    await tool(ReticleTool.FLOW_REPLAY).handler(deps, { flowName: 'consented' });
    await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'consented',
      confirmDangerous: true,
    });

    expect(actArgs).toHaveLength(2);
    expect(actArgs[0]).not.toHaveProperty(DIALOG_CONSENT_ARG);
    expect(actArgs[1]).toMatchObject({ [DANGEROUS_ACTION_CONFIRM_ARG]: true });
    expect(actArgs[1]).not.toHaveProperty(DIALOG_CONSENT_ARG);
  });
});

/**
 * #341: a single-flow replay of a flow that asserts nothing returned a bare `ok`.
 *
 * `reticle_flow_verify` already refuses to count those as passes and says why. The single-flow
 * tool did not, so an agent replaying one flow and reading `status: "ok"` had no way to learn the
 * flow would read `ok` even if the feature were entirely broken.
 *
 * The status stays `ok` deliberately. `buildSuiteVerdict` reaches its unverifiable branch ONLY
 * through `ReplayStatus.OK` and pushes everything else onto `failures`, so introducing an
 * `unverifiable` status would make the suite report an unasserted flow as a FAILED one — a worse
 * lie than the one being fixed, because it sends someone debugging an app that is fine.
 */
describe('reticle_flow_replay — a green that cannot go red (#341)', () => {
  let dir: string;
  let root: string;
  let fs: FileSystemPort;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-unverifiable-'));
    root = join(dir, '.reticle');
    fs = createNodeFileSystem();
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  async function save(
    name: string,
    steps: RecordedStep[],
    annotations?: FlowAnnotations,
  ): Promise<void> {
    const res = await new FlowStore(fs, root, clock).save(program(name, steps), annotations);
    if (!res.ok) {
      throw new Error(`save failed: ${res.code}`);
    }
  }

  function resolvingSession(): Partial<Session> {
    return scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }));
  }

  async function replay(name: string): Promise<FlowReplayResult> {
    const deps = fakeDeps(fs, root, resolvingSession());
    return (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: name,
    })) as FlowReplayResult;
  }

  it('waits for the reloaded page before looking up the first control in a suite', async () => {
    const saved = await new FlowStore(fs, root, clock).save(
      { ...program('submit-order', [actStep('submit')]), startPath: '/orders' },
      {
        stepExpect: new Map([[0, { kind: PredicateKind.ROUTE, pathname: '/saved' }]]),
        dynamic: [],
      },
    );
    expect(saved.ok).toBe(true);

    const url = 'http://localhost:3000/orders';
    const pending: ReticleEvent = {
      t: 0,
      type: EventType.NET_PENDING,
      sessionId: 'demo',
      data: { id: 'orders' },
    };
    const events = [pending];
    const actions: Record<string, unknown>[] = [];
    const lookups: boolean[] = [];
    let rendered = false;
    // The SDK reconnects while the orders request is in flight. Its response renders the button.
    const fresh: Partial<Session> = {
      ...scriptedSession(
        (testid) => {
          lookups.push(rendered);
          return { elements: rendered ? [{ ref: testid }] : [] };
        },
        { actArgs: actions },
      ),
      url,
      elapsed: () => (rendered ? 500 : 0) + actions.length * 500,
      eventsSince: () => {
        if (0 === actions.length) {
          return events;
        }
        return [
          ...events,
          { t: 501, type: EventType.ROUTE_CHANGE, sessionId: 'demo', data: { pathname: '/saved' } },
          { t: 502, type: EventType.DOM_ADDED, sessionId: 'demo', data: { path: 'p.saved' } },
        ];
      },
      onEvent: (listener) => {
        if (!rendered) {
          queueMicrotask(() => {
            rendered = true;
            const done = { ...pending, t: 1, type: EventType.NET_REQUEST };
            events.push(done);
            listener(done);
          });
        }
        return () => undefined;
      },
    };
    let reloaded = false;
    const before = {
      ...scriptedSession(() => ({ elements: [{ ref: 'submit' }] }), {
        onNavigate: () => {
          reloaded = true;
        },
      }),
      url,
    };
    const deps = fakeDeps(fs, root, before);
    deps.sessions = { resolve: () => (reloaded ? fresh : before) as Session } as SessionManager;
    const verdict = await tool(ReticleTool.VERIFY).handler(deps, {
      action: 'flows',
      sessionId: 'demo',
    });
    expect(lookups).not.toContain(false);
    expect(actions).toHaveLength(1);
    expect(verdict).toMatchObject({ status: 'pass' });
  });

  it('a start page that never reconnects returns an unverifiable result before step 1', async () => {
    const stored = await new FlowStore(fs, root, clock).save({
      ...program('lost-start', [actStep('submit')]),
      startPath: '/login',
    });
    if (!stored.ok) {
      throw new Error(`save failed: ${stored.code}`);
    }
    let navigated = false;
    let actions = 0;
    const session: Partial<Session> = {
      id: 'old',
      url: 'http://localhost:3000/home',
      elapsed: () => 0,
      eventsSince: () => [],
      command: (name: string): Promise<CommandResult> => {
        if (name === ReticleCommand.QUERY) {
          return Promise.resolve({
            kind: 'command_result',
            id: 'q',
            ok: true,
            result: { elements: [] },
          });
        }
        if (name === ReticleCommand.NAVIGATE) {
          navigated = true;
          return Promise.resolve({
            kind: 'command_result',
            id: 'n',
            ok: true,
            result: { ok: true },
          });
        }
        if (name === ReticleCommand.ACT) {
          actions += 1;
        }
        return Promise.resolve({ kind: 'command_result', id: 'a', ok: true, result: {} });
      },
    };
    const deps = fakeDeps(fs, root, session);
    deps.sessions = {
      resolve: () => {
        if (navigated) {
          throw new Error('the old document disconnected');
        }
        return session as Session;
      },
    } as SessionManager;

    const result = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'lost-start',
    })) as FlowReplayResult;
    expect(result.status).toBe('unverifiable');
    expect(result.steps).toEqual([]);
    expect(result.unverifiable?.reason).toContain('no page was connected');
    expect(actions).toBe(0);
  }, 8_000);

  it('an assertion-free flow replays ok AND says it proved nothing', async () => {
    await save('asserts-nothing', [actStep('login-submit')]);

    const res = await replay('asserts-nothing');

    // Still ok: the replay genuinely completed. That is the point — the status alone was never
    // going to carry this, which is why a bare `ok` was misleading rather than wrong.
    expect(res.status).toBe(ReplayStatus.OK);
    expect(res.unverifiable?.reason).toBeDefined();
    expect(res.unverifiable?.reason).toMatch(/asserts no observable consequence/);
  });

  it('a flow with a consequence assertion carries no such caveat', async () => {
    // The control. Without it, a bug that attached the caveat unconditionally would pass every
    // other assertion here — and would tell an agent that a genuinely verified flow proved nothing.
    await save('asserts-something', [actStep('login-submit')], {
      stepExpect: new Map(),
      dynamic: [],
      success: { kind: 'signal', name: 'auth:logged-in' },
    });

    const res = await replay('asserts-something');

    expect(res.unverifiable).toBeUndefined();
  });

  it('the single-flow result and the suite agree about the same flow', async () => {
    // The actual invariant. Asserting the field exists in isolation would let the two tools drift
    // apart again, which is the whole defect: two answers to one question about one flow.
    await save('asserts-nothing', [actStep('login-submit')]);
    const flow = await new FlowStore(fs, root, clock).load('asserts-nothing');
    if (!flow.ok) {
      throw new Error('load failed');
    }

    const single = await replay('asserts-nothing');
    const suite = buildSuiteVerdict([{ replay: single, flow: flow.value }]);

    expect(suite.status).toBe('unverifiable');
    expect(suite.unverifiable?.[0]?.reason).toBe(single.unverifiable?.reason);
  });

  it('the reason is declared on the tool output schema, or a profile strips it', () => {
    // `name` was omitted here once and arrived stripped, which is why this is asserted rather
    // than trusted: a field the handler sets and the schema omits returns as nothing, silently.
    const schema = tool(ReticleTool.FLOW_REPLAY).outputSchema;
    expect(schema).toHaveProperty('unverifiable');
    expect(schema).toHaveProperty('status');
    const statusSchema = (schema as Record<string, import('zod').ZodTypeAny>)['status'];
    expect(statusSchema?.description).toContain('unverifiable');
    expect(statusSchema?.safeParse('unverifiable').success).toBe(true);
  });

  it('a flow missing required secrets returns status unverifiable at the tool boundary', async () => {
    const missingSecretFlow: FlowFile = {
      version: 1,
      name: 'missing-secret',
      createdAt: clock.now(),
      steps: [
        {
          tool: 'reticle_act',
          anchor: { kind: AnchorKind.TESTID, value: 'login-password' },
          action: ActionType.FILL,
          args: { value: REDACTED_FILL },
        },
      ],
    };
    await fs.mkdir(flowDir(root));
    await fs.writeFile(
      flowPath(root, asFlowName('missing-secret')),
      JSON.stringify(missingSecretFlow),
    );

    const savedEnv = process.env['RETICLE_SECRET_LOGIN_PASSWORD'];
    delete process.env['RETICLE_SECRET_LOGIN_PASSWORD'];
    try {
      const res = await replay('missing-secret');
      expect(res.status).toBe(ReplayStatus.UNVERIFIABLE);
      expect(res.status).not.toBe(ReplayStatus.OK);
      expect(res.steps).toHaveLength(0);
      expect(res.unverifiable?.reason).toBeDefined();
      expect(res.unverifiable?.reason).toContain('RETICLE_SECRET_LOGIN_PASSWORD');
    } finally {
      if (savedEnv !== undefined) {
        process.env['RETICLE_SECRET_LOGIN_PASSWORD'] = savedEnv;
      }
    }
  });

  it('a flow with an unmet precondition returns status unverifiable at the tool boundary', async () => {
    const unmetPreconditionFlow: FlowFile = {
      version: 1,
      name: 'unmet-precondition',
      createdAt: clock.now(),
      startPath: '/dashboard',
      requires: [{ kind: 'signal', name: 'prerequisite:satisfied' }],
      steps: [
        {
          tool: 'reticle_act',
          anchor: { kind: AnchorKind.TESTID, value: 'login-submit' },
          action: ActionType.CLICK,
        },
      ],
    };
    await fs.mkdir(flowDir(root));
    await fs.writeFile(
      flowPath(root, asFlowName('unmet-precondition')),
      JSON.stringify(unmetPreconditionFlow),
    );

    const deps = fakeDeps(
      fs,
      root,
      scriptedSession((testid) =>
        'absent-header' === testid ? { elements: [] } : { elements: [{ ref: `e-${testid}` }] },
      ),
    );
    deps.sessions.resolve().url = 'http://localhost:3000/login?next=dashboard';
    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'unmet-precondition',
    })) as FlowReplayResult;

    expect(res.status).toBe(ReplayStatus.UNVERIFIABLE);
    expect(res.status).not.toBe(ReplayStatus.OK);
    expect(res.steps).toHaveLength(0);
    expect(res.unverifiable?.reason).toBeDefined();
    expect(res.unverifiable?.reason).toContain('precondition of this flow does not hold');
    expect(res.unverifiable?.reason).toContain('/login');
    expect(res.unverifiable?.reason).not.toContain('next=');
  });

  /*
   * #2034: a flow that declares the route it needs does not run on another page. When replay
   * cannot put the tab there, the result says so, and no step runs.
   */
  it('a declared route that replay cannot reach returns status unverifiable before step 1', async () => {
    const declaresOrders: FlowFile = {
      version: 1,
      name: 'declares-orders',
      createdAt: clock.now(),
      requires: [{ kind: PredicateKind.ROUTE, pathname: '/orders' }],
      steps: [
        {
          tool: 'reticle_act',
          anchor: { kind: AnchorKind.TESTID, value: 'export' },
          action: ActionType.CLICK,
        },
      ],
    };
    await fs.mkdir(flowDir(root));
    await fs.writeFile(
      flowPath(root, asFlowName('declares-orders')),
      JSON.stringify(declaresOrders),
    );
    let actions = 0;
    const session: Partial<Session> = {
      id: 'old',
      url: 'http://localhost:3000/settings',
      elapsed: () => 0,
      eventsSince: () => [],
      command: (name: string): Promise<CommandResult> => {
        if (name === ReticleCommand.ACT) {
          actions += 1;
        }
        // Every NAVIGATE is refused, so the tab stays on /settings.
        return Promise.resolve({
          kind: 'command_result',
          id: 'c',
          ok: true,
          result: name === ReticleCommand.NAVIGATE ? { ok: false } : { elements: [{ ref: 'e1' }] },
        });
      },
    };
    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(fakeDeps(fs, root, session), {
      flowName: 'declares-orders',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.UNVERIFIABLE);
    expect(res.steps).toEqual([]);
    expect(res.unverifiable?.reason).toContain('declares that it starts on /orders');
    expect(res.unverifiable?.reason).toContain('the tab is on /settings');
    expect(actions).toBe(0);
  });
});

/**
 * A replay reports in the language of the product, not only of the DOM.
 *
 * The intent ledger already models `declared → bound → proved` and records which verdict discharged
 * an intent. A flow that carries one should therefore DISCHARGE it when it passes — otherwise the
 * ledger stays open forever on something a suite proves on every run, and a failing flow reports a
 * missing testid where the reader needed "checkout no longer works".
 */
describe('reticle_flow_replay — the business intent a flow discharges', () => {
  let dir: string;
  let root: string;
  let fs: FileSystemPort;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-flow-intent-'));
    root = join(dir, '.reticle');
    fs = createNodeFileSystem();
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  const CHECKED_IN = 'the trip badge reads "checked in" after the traveller checks in';

  function sessionEmitting(signal: string, options: ScriptedSessionOptions = {}): Partial<Session> {
    const event: ReticleEvent = {
      t: 1,
      type: EventType.SIGNAL,
      sessionId: 'demo',
      data: { name: signal },
    };
    return {
      ...scriptedSession((testid) => ({ elements: [{ ref: `e-${testid}` }] }), options),
      eventsSince: () => [event],
    };
  }

  async function save(name: string, annotations?: FlowAnnotations): Promise<void> {
    const res = await new FlowStore(fs, root, clock).save(
      program(name, [actStep('send-checkin')]),
      annotations,
    );
    if (!res.ok) {
      throw new Error(`save failed: ${res.code}`);
    }
  }

  function withIntent(intent: string, signal: string): FlowAnnotations {
    return {
      stepExpect: new Map(),
      dynamic: [],
      intent,
      success: { kind: 'signal', name: signal },
    };
  }

  it('a passing replay marks the intent proved with the verdict that did it', async () => {
    await save('checkin', withIntent(CHECKED_IN, 'trip:checked-in'));
    const deps = fakeDeps(fs, root, sessionEmitting('trip:checked-in'));

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'checkin',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.OK);

    const [intent] = await new IntentStore(fs, root, clock).read();
    expect(intent?.statement).toBe(CHECKED_IN);
    expect(intent?.state).toBe(IntentState.PROVED);
    expect(intent?.provenBy?.verdictId).toContain('checkin');
    expect(intent?.provenBy?.grade).toBe(FlowAssertionGrade.ASSERTED);
  });

  it('a failing replay names the business outcome that is no longer true, then the step', async () => {
    await save('checkin', withIntent(CHECKED_IN, 'trip:checked-in'));
    // The check-in button no longer does anything: the step fails, so the outcome never happens.
    const deps = fakeDeps(fs, root, sessionEmitting('trip:checked-in', { actOk: false }));

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'checkin',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.ERROR);
    expect(res.decision?.summary).toContain(CHECKED_IN);
    expect(res.decision?.whatChanged).toBeDefined();

    // A failed replay must never discharge: the ledger stays open on an outcome nothing proved.
    const [intent] = await new IntentStore(fs, root, clock).read();
    expect(intent?.state).not.toBe(IntentState.PROVED);
  });

  it('an older flow file with no intent replays exactly as it does today', async () => {
    await save('legacy');
    const deps = fakeDeps(fs, root, sessionEmitting('irrelevant'));

    const res = (await tool(ReticleTool.FLOW_REPLAY).handler(deps, {
      flowName: 'legacy',
    })) as FlowReplayResult;
    expect(res.status).toBe(ReplayStatus.OK);
    expect(res.steps).toHaveLength(1);
    expect(await new IntentStore(fs, root, clock).read()).toEqual([]);
  });
});
