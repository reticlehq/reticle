/**
 * What the most recent action was, kept so a LATER tool call can judge the window it opened.
 *
 * Reticle's act and observe tools are separate calls by design — act returns a cursor immediately and
 * the agent decides when to look. That split means the tool doing the judging holds none of the facts
 * the tool doing the acting measured, and every honesty check that needs both has to bridge the gap
 * somewhere. This is that somewhere.
 *
 *  - **cursor** — the evaluation floor for wait_for/assert, so a signal buffered BEFORE the act can
 *    never fake a later pass.
 *  - **source** — where the acted control is written, for failures that have no element left to point
 *    at because the action unmounted it.
 *  - **action + mutatedWithin** — what was done and how much changed inside the target. Without these
 *    the "this click did nothing" check is unreachable on the ordinary act-then-observe flow: an
 *    empty-window test is a statement about the PAGE, and no real app has a quiet page.
 */
interface ActEffect {
  action?: string | undefined;
  /**
   * The ref the action dispatched against. Recorded so the verdict nudge can suggest a call about
   * the element the agent actually touched, rather than a worked example from a document. Written
   * on the SAME success path as `action`, so a refused act leaves neither.
   */
  ref?: string | undefined;
  /** DOM mutations inside the acted element's own subtree. Undefined means nobody measured. */
  mutatedWithin?: number | undefined;
}

/** A navigate whose target has not arrived, and the rule that says when it has. */
interface PendingNavigation {
  target: string;
  reached: (url: string) => boolean;
}

export class LastAct {
  #cursor: number | undefined;
  /** The cursor of the most recent navigation, kept apart from an act's so neither overwrites it. */
  #navigated: number | undefined;
  #source: string | undefined;
  #effect: ActEffect | undefined;
  /** A navigate that answered `confirmed: false`, until a later act or navigate. See below. */
  #pendingNavigation: PendingNavigation | undefined;
  #actionStarts: readonly number[] | undefined;
  /** The act number of each action in `#actionStarts`, when the page reported every one (#2818). */
  #actionActs: readonly number[] | undefined;

  /**
   * Record an action that ACTUALLY DISPATCHED — cursor and effect together, never one without the
   * other.
   *
   * It used to be two setters called BEFORE the ref was resolved, so a refused act (stale ref, a
   * disabled control, a paused page) left a cursor and an empty effect standing. The next observe
   * saw a cursor inside its window, asked for the effect, found `mutatedWithin: undefined` over a
   * quiet window and reported "the click was dispatched and the page settled … the target does not
   * react" — about a click nobody dispatched, blaming a control that was fine, on exactly the
   * re-query-and-retry path the stale-ref message sends the agent down.
   *
   * Marking only on the success path is what makes that unrepeatable: a failure mode added later
   * cannot forget to clean up state that was never written.
   */
  markActed(
    cursor: number,
    action: string | undefined,
    mutatedWithin: number | undefined,
    ref?: string,
  ): void {
    this.#cursor = cursor;
    this.#effect = { action, mutatedWithin, ...(ref === undefined ? {} : { ref }) };
    this.#actionStarts = [cursor];
    this.#actionActs = undefined;
    this.#pendingNavigation = undefined;
  }

  /**
   * When each action of the last act started (#2273). A sequence records one start for each step
   * that ran, so `duplicate-request` can tell two clicks that each saved once from one click sent
   * twice. A single act keeps the one start that `markActed` recorded.
   */
  markActionStarts(starts: readonly number[], acts?: readonly (number | undefined)[]): void {
    if (starts.length > 0) {
      this.#actionStarts = [...starts];
      this.#actionActs = everyActKnown(acts, starts.length);
    }
  }

  /**
   * The action starts of the last act, or undefined when a navigation came after it: the window
   * then starts at the navigation, and the act's steps no longer describe it.
   */
  actionStarts(): readonly number[] | undefined {
    if (this.#cursor === undefined) {
      return undefined;
    }
    if (this.#navigated !== undefined && this.#navigated > this.#cursor) {
      return undefined;
    }
    return this.#actionStarts;
  }
  /**
   * The act number of each action of the last act, or undefined when any step did not report one or
   * a navigation came after it (#2818). `duplicate-request` then groups writes by act, not by time.
   */
  actionActs(): readonly number[] | undefined {
    return this.actionStarts() === undefined ? undefined : this.#actionActs;
  }

  /**
   * A navigation — by URL or by reload — moves the floor without being an act.
   *
   * Reported from the field: an agent reloaded the page, restarted its API, then asserted four
   * strings that were on the screen. Every clause passed and the verdict came back `contradicted`,
   * citing hundreds of failed requests, every one against a resource that no longer existed. The
   * failures were real once; they belonged to the document the reload destroyed.
   *
   * The floor was set only by act, act_sequence and act_and_wait, so navigating left it where it was
   * — or unset, which the caller reads as "judge the whole session". `queryEvents` is journal-backed,
   * so the whole session is durable history that outlives the page. A navigation has to move this or
   * every rule reading the window inherits evidence from a page that is gone.
   *
   * Deliberately NOT `markActed`: a navigation records no act effect. The "this click did nothing"
   * check reads an action with no measured mutation, and a reload written there would be accused of
   * being a dead click.
   */
  markNavigated(cursor: number): void {
    this.#navigated = cursor;
    this.#pendingNavigation = undefined;
  }

  /**
   * A navigate answered `confirmed: false`: its target did not arrive in the wait (#2300).
   *
   * The tab can still show the old document, for example while a client-side route loads. A check
   * then reads text that only the old page shows. `reached` is the navigate's own arrival rule, so
   * "the page reached the target" means the same thing here as in the navigate result.
   */
  markNavigationPending(target: string, reached: (url: string) => boolean): void {
    this.#pendingNavigation = { target, reached };
  }

  /**
   * The target of the navigate that has not arrived while the page is on `currentUrl`, or undefined.
   * A page at the target ends the pending state.
   */
  pendingNavigationAt(currentUrl: string): string | undefined {
    const pending = this.#pendingNavigation;
    if (pending === undefined) {
      return undefined;
    }
    if (pending.reached(currentUrl)) {
      this.#pendingNavigation = undefined;
      return undefined;
    }
    return pending.target;
  }

  /**
   * The evaluation floor: the most recent thing that changed the page, whichever kind it was.
   *
   * `Math.max` rather than last-writer-wins, because the two are recorded by different tools and
   * their order is the agent's, not ours: an act then a reload must floor at the reload, and a reload
   * then an act must floor at the act. Either one going backwards would re-admit the evidence this
   * exists to exclude.
   */
  cursor(): number | undefined {
    if (this.#cursor === undefined) {
      return this.#navigated;
    }
    if (this.#navigated === undefined) {
      return this.#cursor;
    }
    return Math.max(this.#cursor, this.#navigated);
  }

  markSource(source: string | undefined): void {
    this.#source = source;
  }

  source(): string | undefined {
    return this.#source;
  }

  /** Empty when nothing has acted — callers then fall back to checks that need no action context. */
  effect(): ActEffect {
    return this.#effect ?? {};
  }
}

/** The acts, when there is one number for each of `count` actions; otherwise undefined. */
function everyActKnown(
  acts: readonly (number | undefined)[] | undefined,
  count: number,
): readonly number[] | undefined {
  if (acts === undefined || acts.length !== count) {
    return undefined;
  }
  const known = acts.filter((a): a is number => 'number' === typeof a);
  return known.length === count ? known : undefined;
}
