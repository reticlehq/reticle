/**
 * A recorded sequence whose later sub-step targets a control that an earlier sub-step renders (#2279).
 *
 * A select picks a value, and the page mounts a second control only after that choice. The live
 * drive passed, because each sub-step is found after the one before it acted. `replayProgram` found
 * every sub-step before it dispatched any. The later control was not on the page yet, so replay
 * reported its testid as missing and the select never ran.
 *
 * `flow-replay.ts` got the same fix for saved flows in #1638 (`sequence-late-anchor.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { ActionType, ReticleCommand, ReticleTool, type CommandResult } from '@reticlehq/core';
import { replayProgram } from './replay.js';
import type { CompiledProgram, RecordedStep } from './recording/tape/recordings.js';
import type { Session } from '@/portal/session/session.js';

/**
 * A page that starts with the testids in `initial`. Acting on a testid named in `reveals` adds the
 * testids it maps to. Every ACT_SEQUENCE is kept, so a test can see what ran in which batch.
 */
function revealingPage(
  initial: readonly string[],
  reveals: Readonly<Record<string, readonly string[]>>,
): { session: Session; batches: string[][] } {
  const present = new Set(initial);
  const batches: string[][] = [];
  const reply = (ok: boolean, extra: Record<string, unknown> = {}): Promise<CommandResult> =>
    Promise.resolve({ kind: 'command_result', id: 'c', ok, ...extra } as CommandResult);
  const fake = {
    command: (name: string, args: Record<string, unknown> = {}): Promise<CommandResult> => {
      if (ReticleCommand.QUERY === name) {
        const value = String(args['value']);
        return reply(true, {
          result: { elements: present.has(value) ? [{ ref: `r:${value}` }] : [] },
        });
      }
      if (ReticleCommand.ACT_SEQUENCE === name) {
        const batch: string[] = [];
        for (const step of args['steps'] as { ref: string }[]) {
          const testid = step.ref.slice('r:'.length);
          if (!present.has(testid)) {
            return reply(false, { error: `ref '${step.ref}' no longer resolves to an element` });
          }
          batch.push(testid);
          for (const shown of reveals[testid] ?? []) {
            present.add(shown);
          }
        }
        batches.push(batch);
      }
      return reply(true, { result: {} });
    },
    beginAction: (): void => undefined,
    finishAction: (): void => undefined,
  };
  return { session: fake as unknown as Session, batches };
}

function sub(testid: string, action: string = ActionType.CLICK): Record<string, unknown> {
  return { by: 'testid', value: testid, action, args: {} };
}

function program(subs: Record<string, unknown>[]): CompiledProgram {
  const step: RecordedStep = {
    tool: ReticleTool.ACT_SEQUENCE,
    stable: true,
    args: { steps: subs },
  };
  return { name: 'late-anchor', version: 1, steps: [step] };
}

describe('a recorded sub-step can target what an earlier sub-step renders', () => {
  it('runs the select, then finds the control that the select mounted', async () => {
    const { session, batches } = revealingPage(['kind'], { kind: ['detail'] });
    const results = await replayProgram(
      session,
      program([sub('kind', ActionType.SELECT), sub('detail')]),
    );
    expect(results).toEqual([{ tool: ReticleTool.ACT_SEQUENCE, ok: true }]);
    expect(batches).toEqual([['kind'], ['detail']]);
  });

  it('finds a chain of controls, each mounted by the one before it', async () => {
    const { session, batches } = revealingPage(['open'], {
      open: ['edit'],
      edit: ['cancel'],
    });
    const results = await replayProgram(
      session,
      program([sub('open'), sub('edit'), sub('cancel')]),
    );
    expect(results[0]?.ok).toBe(true);
    expect(batches).toEqual([['open'], ['edit'], ['cancel']]);
  });

  it('still sends one batch when every control is on the page at the start', async () => {
    const { session, batches } = revealingPage(['name', 'save'], {});
    const results = await replayProgram(session, program([sub('name'), sub('save')]));
    expect(results[0]?.ok).toBe(true);
    expect(batches).toEqual([['name', 'save']]);
  });
});

describe('a control that no earlier sub-step renders', () => {
  it('runs the sub-steps before it, then names it', async () => {
    const { session, batches } = revealingPage(['kind'], { kind: ['detail'] });
    const results = await replayProgram(session, program([sub('kind'), sub('ghost')]));
    expect(batches).toEqual([['kind']]);
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toContain("testid 'ghost'");
  });

  it('runs nothing when the first sub-step is missing', async () => {
    const { session, batches } = revealingPage(['detail'], {});
    const results = await replayProgram(session, program([sub('kind'), sub('detail')]));
    expect(batches).toEqual([]);
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toContain("testid 'kind'");
  });
});
