/**
 * A replay refuses a destructive press before its first step, not when it reaches it (#2323).
 *
 * The browser refused a recorded "Remove" press at step 3, after steps 1 and 2 had already run, and
 * left the draft half-changed. A refusal can only protect the page if it comes before anything is
 * dispatched, so the replay now reads every recorded press first. The browser guard still reads the
 * live control, which catches a press whose recording names nothing.
 */

import { describe, expect, it } from 'vitest';
import {
  ActionType,
  AnchorKind,
  FLOW_FILE_VERSION,
  FlowFileSchema,
  FlowStepTool,
  ReticleCommand,
  ReticleTool,
  asRef,
  type CommandResult,
  type FlowFile,
  type FlowStep,
} from '@reticlehq/core';
import { waitForPredicate } from '@reticlehq/engine/question/predicate/predicate.js';
import { replayFlow, type FlowReplaySession } from './flow-replay.js';
import { replayProgram } from './replay.js';
import type { CompiledProgram } from './recording/tape/recordings.js';
import type { Session } from '@/portal/session/session.js';

const FAST = 60;

/** Finds every queried control and records each press it is sent. */
class FakeSession implements FlowReplaySession {
  readonly acts: Record<string, unknown>[] = [];
  readonly sequences: unknown[] = [];

  command(name: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
    if (name === ReticleCommand.QUERY) {
      return Promise.resolve({
        kind: 'command_result',
        id: 'q',
        ok: true,
        result: {
          elements: [{ ref: asRef('e1'), role: 'button', name: 'x', states: [], visible: true }],
          hint: { route: '/', presentTestids: [], knownEmptyState: false },
        },
      });
    }
    if (name === ReticleCommand.ACT) {
      this.acts.push(args);
    }
    if (name === ReticleCommand.ACT_SEQUENCE) {
      this.sequences.push(args['steps']);
    }
    return Promise.resolve({ kind: 'command_result', id: 'a', ok: true, result: {} });
  }
  eventsSince(): never[] {
    return [];
  }
  onEvent(): () => void {
    return () => undefined;
  }
  elapsed(): number {
    return 0;
  }
  beginAction(): void {}
  finishAction(): void {}
}

function press(name: string, action: ActionType = ActionType.CLICK): FlowStep {
  return {
    tool: FlowStepTool.ACT,
    anchor: { kind: AnchorKind.ROLE, role: 'button', name },
    action,
    args: {},
  };
}

function flowOf(name: string, steps: FlowStep[]): FlowFile {
  return FlowFileSchema.parse(
    JSON.parse(JSON.stringify({ version: FLOW_FILE_VERSION, name, createdAt: 0, steps })),
  );
}

describe('a saved flow with a destructive press', () => {
  const draft = flowOf('edit-draft', [press('Add line'), press('Save'), press('Remove')]);

  it('refuses before the first step and dispatches nothing', async () => {
    const session = new FakeSession();
    const steps = await replayFlow(session, draft, waitForPredicate, FAST);

    expect(session.acts).toEqual([]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.ok).toBe(false);
    expect(steps[0]?.step).toBe(2);
    expect(steps[0]?.error).toContain('"Remove"');
    expect(steps[0]?.error).toContain('before its first step');
    expect(steps[0]?.error).toContain('confirmDangerous: true');
  });

  it('runs every step when the caller confirms', async () => {
    const session = new FakeSession();
    const steps = await replayFlow(session, draft, waitForPredicate, FAST, true);

    expect(session.acts).toHaveLength(3);
    expect(steps.every((s) => s.ok)).toBe(true);
  });

  it('does not refuse a step the replay stops before', async () => {
    const session = new FakeSession();
    const steps = await replayFlow(session, draft, waitForPredicate, FAST, false, undefined, {
      to: 2,
    });

    expect(session.acts).toHaveLength(2);
    expect(steps.every((s) => s.ok)).toBe(true);
  });

  it('does not refuse a fill into a field whose name has the word', async () => {
    const session = new FakeSession();
    const flow = flowOf('reason', [
      { ...press('Delete reason', ActionType.FILL), args: { value: 'duplicate' } },
    ]);
    const steps = await replayFlow(session, flow, waitForPredicate, FAST);

    expect(session.acts).toHaveLength(1);
    expect(steps[0]?.ok).toBe(true);
  });

  it('does not refuse a link, which the browser judges by where it goes', async () => {
    const session = new FakeSession();
    const flow = flowOf('link', [
      { ...press('Remove'), anchor: { kind: AnchorKind.ROLE, role: 'link', name: 'Remove' } },
    ]);
    const steps = await replayFlow(session, flow, waitForPredicate, FAST);

    expect(session.acts).toHaveLength(1);
    expect(steps[0]?.ok).toBe(true);
  });

  it('refuses a destructive sub-step of a sequence before the sequence runs', async () => {
    const session = new FakeSession();
    const flow = flowOf('seq', [
      press('Open'),
      {
        tool: FlowStepTool.ACT_SEQUENCE,
        anchor: { kind: AnchorKind.ROLE, role: 'form' },
        steps: [press('Select all'), press('Delete')],
      },
    ]);
    const steps = await replayFlow(session, flow, waitForPredicate, FAST);

    expect(session.acts).toEqual([]);
    expect(session.sequences).toEqual([]);
    expect(steps[0]?.step).toBe(1);
    expect(steps[0]?.error).toContain('"Delete"');
  });

  it('does not refuse a sequence that starts with a fill into a field whose name has the word', async () => {
    // A recorded sequence has no action of its own and borrows the anchor of its first sub-step.
    const session = new FakeSession();
    const flow = flowOf('seq-fill', [
      {
        tool: FlowStepTool.ACT_SEQUENCE,
        anchor: { kind: AnchorKind.ROLE, role: 'textbox', name: 'Delete reason' },
        steps: [{ ...press('Delete reason', ActionType.FILL), args: { value: 'duplicate' } }],
      },
    ]);
    const steps = await replayFlow(session, flow, waitForPredicate, FAST);

    expect(session.sequences).toHaveLength(1);
    expect(steps[0]?.ok).toBe(true);
  });

  it('does not read a step with no action as a press', async () => {
    const session = new FakeSession();
    const { action: _none, ...noAction } = press('Remove');
    const steps = await replayFlow(
      session,
      flowOf('no-action', [noAction]),
      waitForPredicate,
      FAST,
    );

    expect(steps[0]?.error ?? '').not.toContain('before its first step');
  });

  it('refuses a destructive press in an invoked flow before the caller runs', async () => {
    const session = new FakeSession();
    const cleanup = flowOf('cleanup', [press('Remove')]);
    const outer = flowOf('outer', [
      press('Open'),
      {
        tool: FlowStepTool.INVOKE,
        anchor: { kind: AnchorKind.TESTID, value: 'cleanup' },
        invoke: 'cleanup',
      },
    ]);
    const steps = await replayFlow(session, outer, waitForPredicate, FAST, false, undefined, {
      resolveFlow: (name) => Promise.resolve('cleanup' === name ? cleanup : undefined),
    });

    expect(session.acts).toEqual([]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toBe(1);
    expect(steps[0]?.error).toContain('cleanup#0');
  });
});

describe('a recorded program with a destructive press', () => {
  const program = {
    name: 'r',
    version: 1,
    steps: [
      {
        tool: ReticleTool.ACT,
        stable: true,
        args: { by: 'role', value: 'button', name: 'Save', action: ActionType.CLICK, args: {} },
      },
      {
        tool: ReticleTool.ACT,
        stable: true,
        args: { by: 'role', value: 'button', name: 'Remove', action: ActionType.CLICK, args: {} },
      },
    ],
  } as unknown as CompiledProgram;

  it('refuses before the first step and dispatches nothing', async () => {
    const session = new FakeSession();
    const results = await replayProgram(session as unknown as Session, program);

    expect(session.acts).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toContain('"Remove"');
  });

  it('runs every step when the caller confirms', async () => {
    const session = new FakeSession();
    const results = await replayProgram(session as unknown as Session, program, true);

    expect(session.acts).toHaveLength(2);
    expect(results.every((r) => r.ok)).toBe(true);
  });
});
