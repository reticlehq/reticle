/**
 * Question goals and evidence-backed answers for the Harness (#2862).
 *
 * A question task ("tell me …", "what is …", "find out …", "how many …") carries no quoted end
 * state to hunt for on the page. The model's word alone is never enough: an answer is returned
 * only when a held check on the page (`reticle_assert` or `reticle_act_and_wait` with a matching
 * positive predicate) agrees with `finish { answer }`.
 */
import {
  GoalKind,
  PredicateKind,
  ReticleTool,
  Verified,
  asRecord,
  asString,
  type AnswerProof,
  type HarnessAnswer,
} from '@reticlehq/core';
import { QUOTED, type Goal, type GoalCheck } from './goals.js';
import type { ToolOutcome } from './harness.js';

/** Shown when a question task ends without a held check matching the answer. */
export const UNPROVED_ANSWER = 'Reticle could not show the answer on the page';

/**
 * Matches a question clause outside quoted strings. Groups capture the question text after
 * "tell me" / "what is" / "what are" / "what's" / "find out", or the full "how many …" clause.
 * A dot with no space after it stays part of a hostname ("example.com").
 */
const QUESTION_CLAUSE =
  /\b(?:tell\s+me|what(?:\s+is|\s+are|'s)|find\s+out)\s+((?:[^\n.;!?]|[.](?=\S)){1,200})|\b(how\s+many\s+(?:[^\n.;!?]|[.](?=\S)){1,200})/gi;

/** Split chained question clauses so each question produces its own answer goal. */
const QUESTION_SPLIT =
  /,\s*(?:then\s+|and\s+)?(?=(?:tell\s+me|what(?:\s+is|\s+are|'s)|find\s+out|how\s+many)\b)/i;

/** Stop a question clause before a trailing ", then ..." step. */
const QUESTION_TAIL = /,\s*then\b.*$/i;

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Case- and whitespace-normalized text used to require exact agreement between check and claim. */
export const normalizeAnswer = (text: string): string => collapse(text).toLowerCase();

function cleanQuestionText(raw: string): string {
  return collapse(raw.replace(QUESTION_TAIL, '')).replace(/[.,;:!?]+$/, '');
}

/** Extract answer goals from a task prompt, ignoring question phrases inside quotes. */
export function parseQuestionGoals(persona: string | undefined): Goal[] {
  if (persona === undefined) {
    return [];
  }
  const unquoted = persona.replace(QUOTED, ' ');
  const out = new Map<string, Goal>();
  for (const part of unquoted.split(QUESTION_SPLIT)) {
    for (const match of part.matchAll(QUESTION_CLAUSE)) {
      const text = cleanQuestionText(match[1] ?? match[2] ?? '');
      if (0 === text.length || out.has(text)) {
        continue;
      }
      out.set(text, { text, kind: GoalKind.ANSWER });
    }
  }
  return [...out.values()];
}

/** Whether the task prompt asks a question that needs an evidence-backed answer. */
export function asksQuestion(persona: string | undefined): boolean {
  return 0 < parseQuestionGoals(persona).length;
}

/** Unwrap `reticle_run` so checks dispatched through it are inspected like direct calls. */
function unwrapRun(call: ToolOutcome): ToolOutcome {
  if (ReticleTool.RUN !== call.name) {
    return call;
  }
  const args = asRecord(call.args);
  const name = asString(args['tool']);
  if (name === undefined) {
    return call;
  }
  return { ...call, name, args: asRecord(args['args']) };
}

/** Collect positive `text` (`contains`) and `element` (`count`) proofs from a held predicate. */
function proofsFromPredicate(tool: string, raw: unknown): AnswerProof[] {
  const predicate = asRecord(raw);
  const kind = asString(predicate['kind']);
  if (PredicateKind.TEXT === kind) {
    if (true === predicate['absent']) {
      return [];
    }
    const contains = asString(predicate['contains']);
    const cleaned = contains === undefined ? '' : collapse(contains);
    if (0 === cleaned.length) {
      return [];
    }
    return [{ tool, kind: PredicateKind.TEXT, contains: cleaned, verified: Verified.YES }];
  }
  if (PredicateKind.ELEMENT === kind) {
    if (true === predicate['absent']) {
      return [];
    }
    const count = predicate['count'];
    if ('number' !== typeof count || !Number.isInteger(count) || count < 0) {
      return [];
    }
    return [{ tool, kind: PredicateKind.ELEMENT, count, verified: Verified.YES }];
  }
  if (PredicateKind.ALL_OF === kind && Array.isArray(predicate['predicates'])) {
    return predicate['predicates'].flatMap((part) => proofsFromPredicate(tool, part));
  }
  return [];
}

/** All held checks in a drive's call log that can back an answer. Never includes negated checks. */
export function extractHeldAnswerProofs(toolCalls: readonly ToolOutcome[]): AnswerProof[] {
  const proofs: AnswerProof[] = [];
  for (const made of toolCalls) {
    const call = unwrapRun(made);
    if (call.isError) {
      continue;
    }
    const isCheck =
      ReticleTool.ASSERT === call.name ||
      (ReticleTool.ACT_AND_WAIT === call.name &&
        (call.args['until'] !== undefined || call.args['predicate'] !== undefined));
    if (!isCheck) {
      continue;
    }
    if (Verified.YES !== asString(asRecord(call.result)['verified'])) {
      continue;
    }
    const predicate = call.args['until'] ?? call.args['predicate'];
    proofs.push(...proofsFromPredicate(call.name, predicate));
  }
  return proofs;
}

/** Short description of the check that proved an answer. */
export function describeAnswerProof(proof: AnswerProof): string {
  if (proof.contains !== undefined) {
    return `proved by ${proof.tool} (${proof.kind} contains "${proof.contains}")`;
  }
  return `proved by ${proof.tool} (${proof.kind} count ${String(proof.count)})`;
}

/** One summary line for a verified answer. */
export function answerLine(answer: HarnessAnswer): string {
  return `Answer: ${answer.text} (${describeAnswerProof(answer.proof)})`;
}

/** Reason recorded for an answer goal when no held check matches the claimed answer. */
export function unprovedAnswerReason(claimed?: string): string {
  const cleaned = claimed === undefined ? '' : collapse(claimed);
  if (0 === cleaned.length) {
    return UNPROVED_ANSWER;
  }
  return `${UNPROVED_ANSWER}; unproved reading: "${cleaned}"`;
}

function proofMatches(proof: AnswerProof, normalized: string): boolean {
  if (proof.contains !== undefined) {
    return normalizeAnswer(proof.contains) === normalized;
  }
  if (proof.count !== undefined) {
    return String(proof.count) === normalized;
  }
  return false;
}

/**
 * Grade a question goal against the drive's held checks and the model's `finish { answer }`.
 * Returns `answer` only when both exist and agree on the exact normalized text.
 */
export function gradeAnswerGoal(
  goal: Goal,
  claimedAnswer: string | undefined,
  toolCalls: readonly ToolOutcome[],
): { check: GoalCheck; answer?: HarnessAnswer } {
  const claimed = claimedAnswer === undefined ? '' : collapse(claimedAnswer);
  if (0 === claimed.length) {
    return {
      check: {
        kind: GoalKind.ANSWER,
        text: goal.text,
        verified: Verified.UNKNOWN,
        reason: UNPROVED_ANSWER,
      },
    };
  }
  const normalized = normalizeAnswer(claimed);
  const proof = extractHeldAnswerProofs(toolCalls).find((candidate) =>
    proofMatches(candidate, normalized),
  );
  if (proof === undefined) {
    return {
      check: {
        kind: GoalKind.ANSWER,
        text: goal.text,
        verified: Verified.UNKNOWN,
        reason: unprovedAnswerReason(claimed),
      },
    };
  }
  const verifiedText = proof.contains ?? String(proof.count);
  return {
    check: {
      kind: GoalKind.ANSWER,
      text: verifiedText,
      verified: Verified.YES,
      reason: describeAnswerProof(proof),
    },
    answer: { text: verifiedText, proof },
  };
}

/** The unproved line for missed goals, keeping question goals readable without extra quotes. */
export function unprovedGoalsMessage(checks: readonly GoalCheck[]): string | undefined {
  const missed = checks.filter((c) => Verified.YES !== c.verified);
  if (0 === missed.length) {
    return undefined;
  }
  const answerMissed = missed.filter((c) => GoalKind.ANSWER === c.kind);
  const otherMissed = missed.filter((c) => GoalKind.ANSWER !== c.kind);
  const lines: string[] = [];
  for (const check of answerMissed) {
    lines.push(`Not proved: ${check.reason ?? UNPROVED_ANSWER}.`);
  }
  if (0 < otherMissed.length) {
    const formatted = otherMissed
      .map((c) => `${true === c.absent ? 'no ' : ''}"${c.text}" (${c.reason ?? c.verified})`)
      .join(', ');
    lines.push(
      `Not proved: ${formatted}. The drive did not finish the job it was given, whatever its own account says.`,
    );
  }
  return lines.join('\n');
}

/** Reason text when a drive has an unproved answer goal, or undefined when none is unproved. */
export function unprovedAnswerIn(
  goals: readonly { kind?: string; verified: string; reason?: string }[],
): string | undefined {
  const missed = goals.find((g) => GoalKind.ANSWER === g.kind && Verified.YES !== g.verified);
  if (missed === undefined) {
    return undefined;
  }
  return missed.reason ?? UNPROVED_ANSWER;
}
