/**
 * Which landed writes of one identity are a double submit, given the actions that ran (#2273).
 *
 * Two clicks that each save once and one click that the app sends twice leave the same writes:
 * two landed requests of one shape. Only the action starts tell them apart. When they are known,
 * a write is attributed to the last action that started before it, and a double submit is an
 * action that landed two writes or more. A write at the exact millisecond an action started
 * belongs to the action before: an action's own write needs a full round trip after its command,
 * while the previous action's late write can land just before the next one starts (#2804). A declared `net { count: N }` still reports a total
 * past N.
 *
 * When the starts are not known, the window is one action and the declared count is the only
 * thing that can excuse a repeat: up to N landed writes are the declared consequence.
 */
import { ACT_SEQ_FIELD, EventType, type ReticleEvent } from '@reticlehq/core';
import { identityOf, type WriteIdentity } from './write-identity.js';

/** The largest number of landed writes that followed one action. */
export function mostWritesInOneAction(
  landedTimes: readonly number[],
  actionStarts: readonly number[],
): number {
  const perAction = new Map<number, number>();
  for (const t of landedTimes) {
    let slot = 0;
    for (let i = 0; i < actionStarts.length; i++) {
      const start = actionStarts[i];
      if (start !== undefined && start < t) {
        slot = i;
      }
    }
    perAction.set(slot, (perAction.get(slot) ?? 0) + 1);
  }
  return Math.max(0, ...perAction.values());
}

/**
 * True when the landed writes of one identity are a double submit.
 *
 * `declaredCount` is 0 when the assertion declared no count for the endpoint.
 */
export function isDoubleSubmit(
  landedTimes: readonly number[],
  declaredCount: number,
  actionStarts: readonly number[] | undefined,
  landedActs?: readonly (number | undefined)[],
): boolean {
  const landed = landedTimes.length;
  if (landed < 2) {
    return false;
  }
  if (actionStarts === undefined || 0 === actionStarts.length) {
    return landed > declaredCount;
  }
  if (declaredCount > 0 && landed > declaredCount) {
    return true;
  }
  const acts = stampedActs(landedActs, landed);
  if (acts !== undefined) {
    return mostWritesInOneAct(acts) >= 2;
  }
  return mostWritesInOneAction(landedTimes, actionStarts) >= 2;
}

/**
 * The act each landed write was stamped with, or undefined when any write has no stamp (#2818).
 *
 * The page runs one thread: a request an act causes is created after the page ran that act, and a
 * late request of the act before was created earlier. So the stamp is exact where a millisecond
 * comparison is not. One write without a stamp (an older SDK, or a step the page did not run, such
 * as real input) puts the whole group back on the time rule.
 */
function stampedActs(
  landedActs: readonly (number | undefined)[] | undefined,
  landed: number,
): number[] | undefined {
  if (landedActs === undefined || landedActs.length !== landed) {
    return undefined;
  }
  const acts: number[] = [];
  for (const act of landedActs) {
    if (act === undefined) {
      return undefined;
    }
    acts.push(act);
  }
  return acts;
}

/** The largest number of landed writes stamped with one act. */
function mostWritesInOneAct(acts: readonly number[]): number {
  const perAct = new Map<number, number>();
  for (const act of acts) {
    perAct.set(act, (perAct.get(act) ?? 0) + 1);
  }
  return Math.max(0, ...perAct.values());
}

/** The claim a double submit contradicts, worded for the number of actions that ran. */
export function doubleSubmitClaim(actionStarts: readonly number[] | undefined): string {
  const actions = actionStarts?.length ?? 1;
  if (actions > 1) {
    return `each of ${String(actions)} user actions was performed once`;
  }
  return 'one user action was performed';
}

/**
 * When each request was sent, by request id, from its `net.pending` event.
 *
 * A `net.request` is stamped when it COMPLETED. A save that the first click sent and that came back
 * after the second click started would be attributed to the second click, and two clicks that each
 * saved once would read as one click that saved twice. The send time does not move.
 */
export function sendTimes(events: readonly ReticleEvent[]): Map<string, number> {
  const sent = new Map<string, number>();
  for (const event of events) {
    const id = event.data['id'];
    if (event.type === EventType.NET_PENDING && 'string' === typeof id && !sent.has(id)) {
      sent.set(id, event.t);
    }
  }
  return sent;
}

/** When a completed request was sent: its `net.pending` time, else its own time. */
export function sentAt(event: ReticleEvent, sent: ReadonlyMap<string, number>): number {
  const id = event.data['id'];
  return ('string' === typeof id ? sent.get(id) : undefined) ?? event.t;
}

/** One mutating request of a window, as `duplicate-request` weighs it. */
export interface WriteCall {
  t: number;
  /** When it was sent: see `sendTimes`. */
  sent: number;
  landed: boolean;
  identity: WriteIdentity | undefined;
  /** The act the page had run last when it sent this request (#2818). */
  act: number | undefined;
}

/** A mutating request as one write call: its times, whether it landed, its identity and act. */
export function writeCallOf(
  event: ReticleEvent,
  landed: boolean,
  sent: ReadonlyMap<string, number>,
): WriteCall {
  return {
    t: event.t,
    sent: sentAt(event, sent),
    landed,
    identity: identityOf(event),
    act: actStampOf(event),
  };
}

/** The act the page had run last when it sent this request, or undefined (#2818). */
function actStampOf(event: ReticleEvent): number | undefined {
  const act = event.data[ACT_SEQ_FIELD];
  return 'number' === typeof act ? act : undefined;
}

/**
 * The act stamp of each landed write of a group, or undefined when the window's actions did not all
 * report their act: a stamp is only compared with stamps the same way (#2818).
 */
export function landedActsOf(
  group: readonly WriteCall[],
  actionActs: readonly number[] | undefined,
): (number | undefined)[] | undefined {
  return actionActs === undefined ? undefined : group.filter((c) => c.landed).map((c) => c.act);
}
