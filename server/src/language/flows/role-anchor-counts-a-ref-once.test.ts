/**
 * A role anchor with `alsoRoles` counts each control once (#2058).
 *
 * The SDK answers a `textbox` query with search boxes too (`matchesRole` in the browser's
 * query-finders). An anchor that accepts `textbox` and `searchbox` ran both queries, got the one
 * search input twice, and read one control as two: the replay refused it as ambiguous.
 *
 * Two different controls that the roles of one anchor match are still ambiguous. A replay must not
 * pick one of them.
 */
import { describe, expect, it } from 'vitest';
import {
  ActionType,
  AnchorKind,
  FLOW_FILE_VERSION,
  ReticleCommand,
  ReticleTool,
  asRef,
  asString,
  type CommandResult,
  type FlowAnchor,
  type FlowFile,
} from '@reticlehq/core';
import { waitForPredicate } from '@reticlehq/engine/question/predicate/predicate.js';
import { replayFlow, type FlowReplaySession } from './flow-replay.js';

const LABEL = 'Max clicks:';
const FAST = 60;

interface Field {
  ref: string;
  role: string;
  name: string;
}

/** A page that answers a role query like the SDK, and records each control it acts on. */
function sdkPage(fields: readonly Field[]): FlowReplaySession & { acted: string[] } {
  const acted: string[] = [];
  const matchesRole = (actual: string, queried: string): boolean =>
    actual === queried || ('textbox' === queried && 'searchbox' === actual);
  return {
    acted,
    command(name: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
      if (ReticleCommand.QUERY === name) {
        const role = asString(args['value']) ?? '';
        const wanted = asString(args['name']);
        const elements = fields
          .filter((f) => matchesRole(f.role, role) && (wanted === undefined || wanted === f.name))
          .map((f) => ({
            ref: asRef(f.ref),
            role: f.role,
            name: f.name,
            states: [],
            visible: true,
          }));
        const hint = { route: '/', presentTestids: [], knownEmptyState: false };
        return Promise.resolve({
          kind: 'command_result',
          id: 'q',
          ok: true,
          result: { elements, hint },
        });
      }
      const ref = asString(args['ref']);
      if (ref !== undefined) {
        acted.push(ref);
      }
      const result = { dispatched: true, settled: true, valueChanged: true };
      return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result });
    },
    eventsSince: () => [],
    onEvent: () => () => undefined,
    elapsed: () => 0,
  };
}

const anchor = (role: string, alsoRoles?: string[]): FlowAnchor => ({
  kind: AnchorKind.ROLE,
  role,
  name: LABEL,
  ...(alsoRoles === undefined ? {} : { alsoRoles }),
});

const fillFlow = (target: FlowAnchor): FlowFile => ({
  version: FLOW_FILE_VERSION,
  name: 'max-clicks',
  createdAt: 0,
  steps: [{ tool: ReticleTool.ACT, anchor: target, action: ActionType.FILL, args: { value: '5' } }],
});

describe('a role anchor with alsoRoles', () => {
  it('acts on a search input that the textbox and the searchbox query both find', async () => {
    const page = sdkPage([{ ref: 'e-search', role: 'searchbox', name: LABEL }]);
    const [step] = await replayFlow(
      page,
      fillFlow(anchor('textbox', ['searchbox'])),
      waitForPredicate,
      FAST,
    );
    expect(step?.ok).toBe(true);
    expect(page.acted).toEqual(['e-search']);
  });

  it('finds the field by another role when the build changed the input type', async () => {
    const page = sdkPage([{ ref: 'e-number', role: 'spinbutton', name: LABEL }]);
    const [step] = await replayFlow(
      page,
      fillFlow(anchor('textbox', ['spinbutton'])),
      waitForPredicate,
      FAST,
    );
    expect(step?.ok).toBe(true);
    expect(page.acted).toEqual(['e-number']);
  });

  it('is ambiguous on a textbox and a spinbutton of the same name', async () => {
    const page = sdkPage([
      { ref: 'e-text', role: 'textbox', name: LABEL },
      { ref: 'e-number', role: 'spinbutton', name: LABEL },
    ]);
    const [step] = await replayFlow(
      page,
      fillFlow(anchor('textbox', ['spinbutton'])),
      waitForPredicate,
      FAST,
    );
    expect(step?.ok).toBe(false);
    expect(page.acted).toEqual([]);
  });

  it('is ambiguous on two textboxes of the same name', async () => {
    const page = sdkPage([
      { ref: 'e-1', role: 'textbox', name: LABEL },
      { ref: 'e-2', role: 'textbox', name: LABEL },
    ]);
    const [step] = await replayFlow(page, fillFlow(anchor('textbox')), waitForPredicate, FAST);
    expect(step?.ok).toBe(false);
    expect(page.acted).toEqual([]);
  });
});
