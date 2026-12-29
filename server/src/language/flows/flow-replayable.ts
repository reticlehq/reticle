/**
 * Whether a saved flow can replay at all, decided when it is saved, and what save changes so it can.
 *
 * Of 34 flows saved over one night, 5 replayed green. None of the misses was a defect in the app:
 * a flow with no starting page, an anchor six buttons share, a live count ("Open 336") the next run
 * cannot see again, or a step that WROTE real data each time it replayed. Each was found by a
 * replay that drifted, never said when the flow was saved. This says it at save, and again with
 * every suite verdict.
 *
 * Pure: a flow in, a flow or a report out. No IO, no clock.
 */
import { z } from 'zod';
import {
  ActionType,
  AnchorKind,
  DEGRADED_ANCHOR_ROLE,
  MUTATING_METHODS,
  PredicateKind,
  SELECT_VALUES_ARG,
  UploadArg,
  type FlowFile,
  type FlowStep,
  type Predicate,
} from '@reticlehq/core';

export const Replayable = {
  YES: 'replayable',
  NO: 'not_replayable',
  /** It replays, but an expect names data the next run will not see again. */
  DATA_BOUND: 'data_bound',
} as const;
export type Replayable = (typeof Replayable)[keyof typeof Replayable];

export interface Replayability {
  status: Replayable;
  /** One sentence for each reason, by step. Absent when there is nothing to say. */
  why?: string[];
  /** A step sends a write request, so a replay changes real data. */
  writes?: true;
  /**
   * Each step whose text check save made word-level: the words are checked, the number is not, so
   * a replay passes with any count (#2469). Declared because the transform drops data (rule 11).
   */
  relaxed?: string[];
}

/** Whether a replay of this flow means exactly what its drive proved: nothing to say about it. */
export function replaysAsSaved(report: Replayability): boolean {
  return (
    Replayable.YES === report.status && report.writes === undefined && report.relaxed === undefined
  );
}

const NUMBER = /\d[\d,.]*/g;
const HAS_NUMBER = /\d/;
/** The words of a money check. Its number IS the claim, so it is never made word-level. */
const MONEY = /credit|price|cost|charge|balance|paid|pay|invoice|refund|\$|€|£/i;
/** A fragment kept as the words of a count: at least two letters. */
const WORDS = /[A-Za-z]{2,}/;
const NUMBER_PATTERN = '\\d[\\d,.]*';
const MATCHES_PATTERN = 'matchesPattern';

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A text expect with a live count, made word-level: the words stay exact, the number may change.
 * Undefined when it cannot be: no words beside the number, a money check, or a `satisfies` already.
 */
function wordLevel(contains: string, money: boolean): Predicate | undefined {
  if (money || MONEY.test(contains)) {
    return undefined;
  }
  const words = contains
    .split(NUMBER)
    .map((part) => part.trim())
    .filter((part) => WORDS.test(part))
    .sort((a, b) => b.length - a.length)[0];
  if (words === undefined) {
    return undefined;
  }
  const pattern = contains.split(NUMBER).map(escapeRegex).join(NUMBER_PATTERN);
  return {
    kind: PredicateKind.TEXT,
    contains: words,
    satisfies: { property: MATCHES_PATTERN, pattern },
  };
}

function relax(predicate: Predicate, money: boolean): Predicate {
  if (PredicateKind.ALL_OF === predicate.kind || PredicateKind.ANY_OF === predicate.kind) {
    return { ...predicate, predicates: predicate.predicates.map((p) => relax(p, money)) };
  }
  if (
    PredicateKind.TEXT === predicate.kind &&
    predicate.satisfies === undefined &&
    // An absent count stays exact: made word-level, it says no count is on the page, and a page
    // that shows another count fails it.
    true !== predicate.absent &&
    predicate.contains !== undefined &&
    HAS_NUMBER.test(predicate.contains)
  ) {
    const relaxed = wordLevel(predicate.contains, money);
    if (relaxed !== undefined) {
      const { contains: _contains, ...rest } = predicate;
      return { ...rest, ...relaxed };
    }
  }
  return predicate;
}

/** Every leaf predicate under a composite, `not` included: a count is data-bound either way. */
function leaves(predicate: Predicate | undefined): Predicate[] {
  if (predicate === undefined) {
    return [];
  }
  if (PredicateKind.ALL_OF === predicate.kind || PredicateKind.ANY_OF === predicate.kind) {
    return predicate.predicates.flatMap(leaves);
  }
  if (PredicateKind.NOT === predicate.kind) {
    return leaves(predicate.predicate);
  }
  return [predicate];
}

/** The write requests an expect names, as "METHOD url": the ones it asks for, and the ones it forbids. */
interface NamedWrites {
  sends: string[];
  forbids: string[];
}

/**
 * A request the expect forbids is not a write: `count: 0`, or a request under `not`. The two
 * cancel, so `not` over `count: 0` asks for the request again.
 */
function namedWrites(predicate: Predicate | undefined, negated = false): NamedWrites {
  const none: NamedWrites = { sends: [], forbids: [] };
  if (predicate === undefined) {
    return none;
  }
  if (PredicateKind.ALL_OF === predicate.kind || PredicateKind.ANY_OF === predicate.kind) {
    return predicate.predicates
      .map((p) => namedWrites(p, negated))
      .reduce(
        (all, one) => ({
          sends: [...all.sends, ...one.sends],
          forbids: [...all.forbids, ...one.forbids],
        }),
        none,
      );
  }
  if (PredicateKind.NOT === predicate.kind) {
    return namedWrites(predicate.predicate, !negated);
  }
  if (
    PredicateKind.NET !== predicate.kind ||
    predicate.method === undefined ||
    !MUTATING_METHODS.includes(predicate.method.toUpperCase())
  ) {
    return none;
  }
  const named = `${predicate.method.toUpperCase()} ${predicate.urlContains ?? ''}`.trim();
  if (negated === (0 !== predicate.count)) {
    return { sends: [], forbids: [named] };
  }
  return { sends: [named], forbids: [] };
}

/** The write requests an expect asks for, as "METHOD url". */
function writesNamed(predicate: Predicate | undefined): string[] {
  return namedWrites(predicate).sends;
}

/**
 * Why a step marked `writes` whose expect names no write is a write.
 *
 * The recorder marks a step that sent a write request. Before #2497, save also marked a step whose
 * expect only FORBIDS a write request, and the file keeps that mark. The two marks look the same, so
 * the mark stays: a replay that sends real data is worse than a flow held back. The reason then names
 * the forbidden request and says how to clear the mark.
 */
function markedWriteReason(at: string, expect: Predicate | undefined): string {
  const forbids = namedWrites(expect).forbids;
  if (0 === forbids.length) {
    return `step ${at} sent a write request when it was recorded`;
  }
  return `step ${at} is marked as a write, but its expect forbids ${forbids.join(', ')}. An older version marked such a step. If the step sends no write request, remove "writes": true from the step in the flow file`;
}

/** The text checks whose number save made "any number", as the words they kept. */
function anyNumber(predicate: Predicate | undefined): string[] {
  return leaves(predicate).flatMap((leaf) =>
    PredicateKind.TEXT === leaf.kind &&
    MATCHES_PATTERN === leaf.satisfies?.property &&
    'string' === typeof leaf.satisfies.pattern &&
    leaf.satisfies.pattern.includes(NUMBER_PATTERN)
      ? [leaf.satisfies.pattern.split(NUMBER_PATTERN).join('N').replace(/\\(.)/g, '$1')]
      : [],
  );
}

/** The live data an expect names: a number in text, in an element's name or text, or in state. */
function liveData(predicate: Predicate | undefined): string[] {
  return leaves(predicate).flatMap((leaf): string[] => {
    if (PredicateKind.TEXT === leaf.kind && leaf.satisfies === undefined) {
      return leaf.contains !== undefined && HAS_NUMBER.test(leaf.contains) ? [leaf.contains] : [];
    }
    if (PredicateKind.ELEMENT === leaf.kind) {
      return [leaf.query.name, leaf.query.text].filter(
        (value): value is string => value !== undefined && HAS_NUMBER.test(value),
      );
    }
    if (PredicateKind.STATE === leaf.kind && 'number' === typeof leaf.equals) {
      return [`${leaf.path} = ${String(leaf.equals)}`];
    }
    return [];
  });
}

/** The expect as it is saved: as written when the author declared it, else word-level. */
function readyExpect(
  expect: Predicate | undefined,
  money: boolean,
  exactNumbers: boolean,
): Predicate | undefined {
  if (expect === undefined || exactNumbers) {
    return expect;
  }
  return relax(expect, money);
}

function readyStep(step: FlowStep, money: boolean, exactNumbers: boolean): FlowStep {
  const steps = step.steps?.map((sub) => readyStep(sub, money, exactNumbers));
  const expect = readyExpect(step.expect, money, exactNumbers);
  const writes =
    true === step.writes ||
    0 < writesNamed(step.expect).length ||
    true === steps?.some((sub) => true === sub.writes);
  return {
    ...step,
    ...(expect === undefined ? {} : { expect }),
    ...(steps === undefined ? {} : { steps }),
    ...(writes ? { writes: true } : {}),
  };
}

/**
 * The flow as it is saved: a live count in a text expect becomes word-level where the step allows
 * it, and a step whose expect names a write request is marked `writes`. A money check keeps its
 * number exact, and the report then says the flow is bound to the data.
 *
 * `exactNumbers` is for a flow that its author saved on purpose. Its checks are the author's
 * claims, so each number stays as written, and the report says the flow is bound to the data. A
 * word-level check passed a replay after the count it had proved changed (#2469).
 */
export function readyForReplay(flow: FlowFile, exactNumbers = false): FlowFile {
  const money = MONEY.test(flow.intent ?? '');
  return { ...flow, steps: flow.steps.map((step) => readyStep(step, money, exactNumbers)) };
}

interface Addressed {
  at: string;
  step: FlowStep;
}

function addressed(steps: readonly FlowStep[], prefix = ''): Addressed[] {
  return steps.flatMap((step, i) => {
    const at = `${prefix}${String(i + 1)}`;
    return [{ at, step }, ...addressed(step.steps ?? [], `${at}.`)];
  });
}

/**
 * The upload args that hold a file. The daemon reads `path`. With a name or a type alone, a replay
 * uploads a placeholder body, not the file.
 */
const UPLOAD_FILE_ARGS = [UploadArg.PATH, UploadArg.CONTENT];

/**
 * What a recorded step lacks that its replay needs. The recorder keeps such a step, so the loss is
 * said here: a page does not give the path of a chosen file, and a replay selects one option.
 */
function missingInput(step: FlowStep): string | undefined {
  const args = step.args ?? {};
  if (
    ActionType.UPLOAD === step.action &&
    !UPLOAD_FILE_ARGS.some((key) => 'string' === typeof args[key])
  ) {
    return 'uploads a file that the recording does not hold; add args.path to the step';
  }
  const values = args[SELECT_VALUES_ARG];
  if (ActionType.SELECT === step.action && Array.isArray(values) && !('value' in args)) {
    return `selects ${String(values.length)} options, and a replay can select only one`;
  }
  return undefined;
}

/** Whether the flow can replay, and why not, by step. */
export function replayability(flow: FlowFile): Replayability {
  const blocked: string[] = [];
  const bound: string[] = [];
  const writes: string[] = [];
  const relaxed: string[] = [];
  if (flow.startPath === undefined || '' === flow.startPath) {
    blocked.push('no starting page was recorded, so a replay starts wherever the tab is');
  }
  for (const { at, step } of addressed(flow.steps)) {
    // A hand-written flow read without the schema can lack an anchor; it then says nothing here.
    const anchor: FlowStep['anchor'] | undefined = (step as Partial<FlowStep>).anchor;
    // A sequence's own anchor is a copy of a sub-step's; the sub-step answers for it.
    const own = step.steps === undefined;
    if (
      own &&
      (true === step.degraded ||
        (AnchorKind.ROLE === anchor?.kind && DEGRADED_ANCHOR_ROLE === anchor.role))
    ) {
      blocked.push(`step ${at} has no anchor a replay can find`);
    } else if (
      own &&
      AnchorKind.TESTID === anchor?.kind &&
      anchor.of !== undefined &&
      anchor.nth === undefined
    ) {
      blocked.push(
        `step ${at} anchors on test id '${anchor.value}', which ${String(anchor.of)} elements share`,
      );
    }
    const missing = own ? missingInput(step) : undefined;
    if (missing !== undefined) {
      blocked.push(`step ${at} ${missing}`);
    }
    if (
      own &&
      AnchorKind.ROLE === anchor?.kind &&
      anchor.name !== undefined &&
      HAS_NUMBER.test(anchor.name)
    ) {
      bound.push(`step ${at} acts on a control named '${anchor.name}', a live count`);
    }
    for (const data of liveData(step.expect)) {
      bound.push(`step ${at} expects '${data}', live data`);
    }
    for (const words of anyNumber(step.expect)) {
      relaxed.push(
        `step ${at} checks '${words}' with any number N, so a replay passes after the count changes; to check the number, save the expect with satisfies { property: "matchesPattern", pattern } that names it`,
      );
    }
    for (const write of own ? writesNamed(step.expect) : []) {
      writes.push(`step ${at} sends ${write}`);
    }
    if (own && true === step.writes && 0 === writesNamed(step.expect).length) {
      writes.push(markedWriteReason(at, step.expect));
    }
  }
  const why = [...blocked, ...bound, ...writes];
  let status: Replayable = Replayable.YES;
  if (0 < blocked.length) {
    status = Replayable.NO;
  } else if (0 < bound.length) {
    status = Replayable.DATA_BOUND;
  }
  return {
    status,
    ...(0 === why.length ? {} : { why }),
    ...(0 === writes.length ? {} : { writes: true }),
    ...(0 === relaxed.length ? {} : { relaxed }),
  };
}

/** The suite's argument and field for this, worded once. */
export const SKIP_WRITES_ARG = z
  .boolean()
  .optional()
  .describe(
    'Certify without changing data: hold back every flow with a step that sends a write request (POST, PUT, PATCH, DELETE), and name them in `skippedWrites`.',
  );
export const REPLAYABILITY_OUTPUT = z
  .array(z.unknown())
  .optional()
  .describe(
    'Each flow that cannot replay as saved: not_replayable (no starting page, an anchor no replay can find or several elements share, a step without its input) or data_bound (live data in an expect), writes when a step sends a write request, and relaxed when a text check accepts any number. A drift on such a flow is the flow, not the app; a pass on a relaxed step did not check its number.',
  );
