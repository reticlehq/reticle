import {
  ActionType,
  AnchorKind,
  QueryBy,
  asRecord,
  asString,
  destructiveActionWord,
  type FlowFile,
  type FlowStep,
  type FlowStepResult,
} from '@reticlehq/core';

/** The actions the browser guard refuses on a destructive control: the ones that press it. */
const PRESSES: ReadonlySet<string> = new Set([
  ActionType.CLICK,
  ActionType.DBLCLICK,
  ActionType.CHECK,
  ActionType.UNCHECK,
  ActionType.SUBMIT,
]);

const LINK_ROLE = 'link';

/** A replay step that the up-front check refuses, and the words that say why. */
export interface UpFrontRefusal {
  step: number;
  at: string;
  error: string;
}

/**
 * Why a recorded press would be refused, read from the name its anchor recorded.
 *
 * Only the words that destroy something: the browser guard reads money words too, but not on a
 * control that only opens a menu, and the recording does not say which kind of control it was. A
 * link is left out too: the guard judges a link by where it goes, which the recording does not keep.
 * So for the name it recorded, this check refuses no press that the live guard would let run.
 */
function destructivePress(action: unknown, role: unknown, name: unknown): string | undefined {
  const words = asString(name);
  const kind = asString(role);
  if (words === undefined || LINK_ROLE === kind || !PRESSES.has(asString(action) ?? '')) {
    return undefined;
  }
  const word = destructiveActionWord(words, kind);
  return word === undefined
    ? undefined
    : `presses ${kind ?? 'control'} "${words}", and "${word}" reads as destructive`;
}

function upFrontRefusal(step: number, at: string, why: string): UpFrontRefusal {
  return {
    step,
    at,
    error:
      `step ${at} ${why}. The replay refused it before its first step, so nothing was pressed. ` +
      'To run the flow, replay it again with confirmDangerous: true.',
  };
}

function flowStepPress(step: FlowStep): string | undefined {
  const anchor = step.anchor;
  if (anchor.kind !== AnchorKind.ROLE && anchor.kind !== AnchorKind.COMPONENT) {
    return undefined;
  }
  // A missing action is not a press: the runner sends it as ''.
  return destructivePress(step.action, anchor.role, anchor.name);
}

/**
 * The first step of a saved flow that the browser would refuse as destructive (#2323).
 *
 * Read before any step is dispatched, so a refusal leaves the page as it was. A refusal at the step
 * itself came after the earlier steps had changed the app, and left the work half done. Sub-steps of
 * a sequence and the steps of an invoked flow count, because the replay runs them too.
 */
export async function firstDestructiveFlowStep(
  flow: FlowFile,
  window: { from: number; to: number },
  resolve?: (name: string) => Promise<FlowFile | undefined>,
  chain: readonly string[] = [],
): Promise<UpFrontRefusal | undefined> {
  const end = Math.min(window.to, flow.steps.length);
  for (let index = window.from; index < end; index += 1) {
    const step = flow.steps[index];
    if (step === undefined) {
      continue;
    }
    const at = `${flow.name}#${String(index)}`;
    // A sequence has no action of its own and borrows its first sub-step's anchor: read the subs.
    for (const part of step.steps ?? [step]) {
      const why = flowStepPress(part);
      if (why !== undefined) {
        return upFrontRefusal(index, at, why);
      }
    }
    const invoked = step.invoke;
    if (invoked === undefined || chain.includes(invoked) || invoked === flow.name) {
      continue;
    }
    const sub = await resolve?.(invoked);
    if (sub === undefined) {
      continue;
    }
    const inner = await firstDestructiveFlowStep(sub, { from: 0, to: sub.steps.length }, resolve, [
      ...chain,
      flow.name,
    ]);
    if (inner !== undefined) {
      return { ...inner, step: index };
    }
  }
  return undefined;
}

function programStepPress(args: Record<string, unknown>): string | undefined {
  return QueryBy.ROLE === args['by']
    ? destructivePress(args['action'], args['value'], args['name'])
    : undefined;
}

/** The parts of a compiled recording that the check reads. */
interface RecordedProgram {
  name: string;
  steps: readonly { args: Record<string, unknown>; invoke?: string }[];
}

/** The same check for a compiled recording: its act steps and the sub-steps of its sequences. */
export function firstDestructiveProgramStep(
  program: RecordedProgram,
  resolve?: (name: string) => RecordedProgram | undefined,
  chain: readonly string[] = [],
): UpFrontRefusal | undefined {
  let index = -1;
  for (const step of program.steps) {
    index += 1;
    const at = `${program.name}#${String(index)}`;
    const subs = Array.isArray(step.args['steps']) ? step.args['steps'] : [];
    for (const part of [step.args, ...subs.map(asRecord)]) {
      const why = programStepPress(part);
      if (why !== undefined) {
        return upFrontRefusal(index, at, why);
      }
    }
    const invoked = step.invoke;
    if (invoked === undefined || chain.includes(invoked) || invoked === program.name) {
      continue;
    }
    const sub = resolve?.(invoked);
    const inner =
      sub === undefined
        ? undefined
        : firstDestructiveProgramStep(sub, resolve, [...chain, program.name]);
    if (inner !== undefined) {
      return { ...inner, step: index };
    }
  }
  return undefined;
}

/**
 * The whole result of a flow replay that the up-front check refuses, or undefined to go on.
 *
 * Only the outermost replay checks: it has already read every invoked flow, and an invoked flow that
 * checked again would refuse after its caller's earlier steps ran.
 */
export async function refuseDestructiveUpFront(
  flow: FlowFile,
  confirmDangerous: boolean,
  options: {
    at?: number;
    to?: number;
    via?: readonly unknown[];
    resolveFlow?: (name: string) => Promise<FlowFile | undefined>;
  },
): Promise<FlowStepResult[] | undefined> {
  if (confirmDangerous || options.via !== undefined) {
    return undefined;
  }
  const window = { from: options.at ?? 0, to: options.to ?? flow.steps.length };
  const refused = await firstDestructiveFlowStep(flow, window, options.resolveFlow);
  if (refused === undefined) {
    return undefined;
  }
  const tool = flow.steps[refused.step]?.tool;
  return [
    {
      step: refused.step,
      ...(tool === undefined ? {} : { tool }),
      anchor: '',
      at: refused.at,
      ok: false,
      error: refused.error,
    },
  ];
}
