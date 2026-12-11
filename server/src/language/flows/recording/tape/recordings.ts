import { FlowStepTool, PredicateKind, type FlowFile, type Predicate } from '@reticlehq/core';

/** One captured agent action, normalized for replay. */
export interface RecordedStep {
  /** ReticleTool.ACT | ReticleTool.ACT_SEQUENCE */
  tool: string;
  /** Normalized args: refs replaced by { by:'testid', value } where resolvable. */
  args: Record<string, unknown>;
  /** false if any ref could not be normalized to a testid (replay only valid in-session). */
  stable: boolean;
  /** The caller's per-step wait budget, when one was explicitly provided. */
  timeoutMs?: number;
  /** The act_sequence `burst` gap, when the sequence was driven with one. See FlowStep.burstMs. */
  burstMs?: number;
  /** Optional post-condition annotation carried into the on-disk flow's expect. */
  expect?: Predicate;
  /**
   * The route this step ran on. RECORDER-INTERNAL: it never reaches the on-disk flow.
   *
   * It exists so an ambient tape — which records a whole session rather than a journey somebody
   * chose — can be cut into journeys at session end. Without it the tape is one flow that starts at
   * the login screen and ends wherever the agent stopped, and replaying a suite of those fails on
   * the second one: the app is already authenticated, so the login steps no longer apply. See
   * drive-flow.ts, and the same hazard written down in bench/harness/suite-rre.mjs.
   */
  route?: string;
  /**
   * The document this step runs, when the step is an INVOCATION rather than an action.
   *
   * Written by `stop` when a nested recording closes inside an outer one. `tool` and `args` are
   * still present and still describe nothing the replayer should dispatch — a consumer reads
   * `invoke` first and treats the step as a call.
   */
  invoke?: string;
  /**
   * Network mocks were active on this step's tab when it ran. RECORDER-INTERNAL, ambient tape only,
   * like `route`: a journey that ran against mocked responses replays against the real backend,
   * so it is not auto-saved (#1459).
   */
  mocked?: true;
  /** The page this step ran on. Written to the saved step (unlike `route`, which cuts journeys). */
  page?: string;
  /** The page it ended on once it settled — see `markEnded`. */
  endPage?: string;
  /** Why the agent took this step: the `intent` it declared on the action. Names the saved flow. */
  intent?: string;
  /**
   * Why a consequence this step PROVED is not in the flow: the flow file could not express it (a
   * session ref such as `e12` means nothing on a later page). Said at stop, so a weaker flow is
   * never saved silently.
   */
  unkeptExpect?: string;
  /** The step sent a write request (POST, PUT, PATCH, DELETE) while it was recorded. */
  writes?: true;
}

interface ActiveRecording {
  cursor: number;
  /**
   * The session (tab) that started it. Only that session's steps join it: one daemon serves every
   * agent and app on the machine, and capturing into every open recording put a click from an
   * unrelated app into somebody else's saved flow (#988). Absent: takes every session's steps.
   */
  session?: string;
  steps: RecordedStep[];
  /** The route the journey began on. See CompiledProgram.startPath. */
  startPath?: string;
  /** The page language at start. See CompiledProgram.startLang. */
  startLang?: string;
  /**
   * The document the tab was on at start. A full-page load makes a new one even when the SDK keeps
   * its session id, and its clock is from a different connection, so this is how stop tells (#1411).
   */
  document?: string;
  /**
   * For each recording that was ALREADY in flight when this one started, how many steps it had.
   *
   * That mark is what makes a sub-flow boundary knowable. `capture` appends to every active
   * recording, so a nested span lands in the outer one INLINED — which is a composite-shaped
   * journey with none of composition's value: the drift still reports "step 34 of onboarding",
   * repair still has to happen in every copy, and the sub-journey cannot be reused. With the mark,
   * `stop` can replace exactly the span it owns with a single invocation.
   *
   * Recorded at START rather than derived at stop, because by then the outer recording has grown
   * and there is nothing left to say where this one began.
   */
  openedOver: ReadonlyMap<string, number>;
}

/** A finished, replayable program compiled from a recording. */
export interface CompiledProgram {
  name: string;
  version: number;
  steps: RecordedStep[];
  /*
   * The route recording STARTED on, so a saved flow can navigate there before step 1.
   *
   * Without it a replay begins wherever the page happens to be, and a first step whose whole
   * consequence is "this navigation fetches" quietly fetches nothing when replay is already on the
   * destination — the flow then fails for a reason that has nothing to do with the app. The human
   * recorder has always captured this; the agent's did not, so agent-recorded flows were replayable
   * only from the page they were recorded on. Observed: a green recording went red on replay purely
   * because it started one route further along.
   */
  startPath?: string;
  /** The page language when recording started. See FlowFile.startLang. */
  startLang?: string;
  /**
   * Pages the recording sat on, in order, consecutive stays collapsed. In-memory only — not written
   * to the flow file. Lets save warn about a backtrack (a journey that cannot replay) without a
   * format change.
   */
  routes?: string[];
  /** Who made it — see FlowFile.author. Stamped by the caller that knows. */
  author?: FlowFile['author'];
  /** A sentence built from the steps' expects (an auto-saved drive): see FlowFile.intentDerived. */
  intent?: string;
  intentDerived?: true;
  /** The session (tab) that recorded this program, so save can resolve its project and lease root. */
  session?: string;
}

/**
 * The `tool` written on an invocation step — core's constant, re-exported for this module's callers.
 *
 * NOT a second spelling. It crosses the recorder, the saved file and the replayer, and core is where
 * a string that crosses those is defined; a local copy is a rename away from a recorder that writes
 * what no replayer reads, which is the drift `FlowStepTool` was created to end.
 */
export const INVOKE_TOOL: string = FlowStepTool.INVOKE;

/**
 * Tracks in-flight recordings (name -> { buffer cursor at record_start, captured steps })
 * and the last compiled program per name (for reticle_replay).
 */
/**
 * The recording that is always running.
 *
 * Reserved and double-underscored so an agent cannot name a flow this and silently merge with it.
 * Taking it with `stop()` returns what has accumulated and leaves the store ready to open a fresh
 * one on the next step, so a long session is a series of takeable tapes rather than one unbounded
 * buffer.
 */
export const AMBIENT_RECORDING = '__ambient__';

/**
 * One ambient tape per tab. It was one for the whole daemon, so a drive in ANOTHER app (the console
 * beside the repo's own app) was cut into a flow and saved into this repo's committed `flows/`, and
 * synced to its project. A tape now holds one tab's steps, and that tab's end takes only its own.
 */
export const ambientRecordingOf = (session: string | undefined): string =>
  session === undefined ? AMBIENT_RECORDING : `${AMBIENT_RECORDING}:${session}`;

/** Whether a recording is an ambient tape: the daemon's own, never one somebody opened. */
export const isAmbient = (name: string): boolean =>
  AMBIENT_RECORDING === name || name.startsWith(`${AMBIENT_RECORDING}:`);

/**
 * Whether a step, or one of its sub-steps, declared a consequence.
 * ponytail: the same test as `carriesAnAssertion` in memory/journal/drive-flow.ts, which this
 * directory may not import. Move both into core if a third caller needs it.
 */
const isChecked = (step: RecordedStep): boolean => {
  const subs = Array.isArray(step.args['steps']) ? (step.args['steps'] as unknown[]) : [];
  return (
    step.expect !== undefined ||
    subs.some((sub) => 'object' === typeof sub && null !== sub && 'expect' in sub)
  );
};

/**
 * How long a journey the ambient tape will hold.
 *
 * Generous, because the cost of one truncated tape is one flow that has to be re-driven, while the
 * cost of no cap is a daemon that grows for as long as it is up. Nothing in the product wants a
 * 400-step regression test: the longest saved flow in the corpus is a small fraction of this.
 */
const AMBIENT_STEP_CAP = 400;

/** How many ended pages keep their unchecked steps for a successor. See takeAmbient. */
const CARRY_CAP = 32;

export class RecordingStore {
  readonly #active = new Map<string, ActiveRecording>();
  readonly #compiled = new Map<string, CompiledProgram>();
  /** Why a compiled program was discarded, until a new one takes its name. Built on read when lazy. */
  readonly #discarded = new Map<string, string | (() => string)>();
  /** A navigation came after the last captured step — see markNavigated. */
  #navigatedSinceStep = false;
  /** Tabs with network mocks installed now, keyed by session ('' for none named). See markMocked. */
  readonly #mocked = new Set<string>();

  /**
   * Steps a tab took after its last check, kept when the APP loaded a new page, by the session that
   * ended. The page that loaded takes them when its own tape opens. See takeAmbient.
   */
  readonly #carried = new Map<string, RecordedStep[]>();

  /**
   * `byHarness`: whether the step being captured was driven by the Harness, which tapes its own.
   * `successorOf`: the session that the same tab connected as after a page load, if any.
   */
  constructor(
    private readonly byHarness: () => boolean = () => false,
    private readonly successorOf: (session: string) => string | undefined = () => undefined,
  ) {}

  /** The carried steps that this session continues, taken. */
  #takeCarried(session: string | undefined): RecordedStep[] {
    if (session === undefined) {
      return [];
    }
    for (const [ended, steps] of this.#carried) {
      // A leased tab comes back from a page load with its own id; any other tab with a new one.
      if (ended === session || this.successorOf(ended) === session) {
        this.#carried.delete(ended);
        return steps;
      }
    }
    return [];
  }

  start(
    name: string,
    cursor: number,
    startPath?: string,
    session?: string,
    document?: string,
    startLang?: string,
  ): void {
    const openedOver = new Map<string, number>();
    for (const [outer, rec] of this.#targets(session)) {
      openedOver.set(outer, rec.steps.length);
    }
    this.#active.set(name, {
      cursor,
      steps: [],
      openedOver,
      ...(startPath === undefined ? {} : { startPath }),
      ...(startLang === undefined ? {} : { startLang }),
      ...(session === undefined ? {} : { session }),
      ...(document === undefined ? {} : { document }),
    });
  }

  /** The open recordings a step from `session` belongs to. See ActiveRecording.session. */
  #targets(session: string | undefined): [string, ActiveRecording][] {
    return [...this.#active].filter(
      ([, rec]) => rec.session === undefined || session === undefined || rec.session === session,
    );
  }

  isRecording(name: string): boolean {
    return this.#active.has(name);
  }

  /**
   * Number of steps captured so far in the named ACTIVE recording (0 if it
   * exists but is empty, undefined if there is no active recording by that name). Lets the annotate
   * compiler target the LAST captured step without exposing the mutable step array.
   */
  stepCount(name: string): number | undefined {
    return this.#active.get(name)?.steps.length;
  }

  /**
   * Append a captured step to every active recording (steps belong to all in-flight spans).
   *
   * The AMBIENT recording is opened here if it is not already, which is what makes recording a
   * property of the system rather than a rule an agent has to remember. Before this, a step driven
   * with no recording open went into the loop below, matched nothing, and was gone — so the journey
   * that could have become a regression test, for free, out of work the agent was doing anyway,
   * existed only when somebody called `record_start` first. A rule that must be remembered on every
   * drive is a rule that is followed on some of them.
   *
   * Opened lazily on the first step rather than in the constructor: a store that never records
   * anything should not carry an empty tape, and "did anything happen at all" stays answerable.
   */
  /**
   * Whether a tab has network mocks installed from now on. Each ambient step on it is marked while
   * they are, so the journey it belongs to is not auto-saved as a flow (#1459).
   */
  markMocked(session: string | undefined, active: boolean): void {
    if (active) {
      this.#mocked.add(session ?? '');
    } else {
      this.#mocked.delete(session ?? '');
    }
  }

  /**
   * `forAmbient` is the step as the ambient tape keeps it, when that differs: a journey's refuted
   * claims stay off the ambient tape, and a recording somebody opened keeps every claim they
   * declared, held or not. See captureVerdictedAct.
   */
  capture(step: RecordedStep, route?: string, session?: string, forAmbient?: RecordedStep): void {
    this.#navigatedSinceStep = false;
    const mocked = this.#mocked.has(session ?? '');
    const ambient = ambientRecordingOf(session);
    if (!this.#active.has(ambient)) {
      this.#active.set(ambient, {
        cursor: 0,
        steps: this.#takeCarried(session),
        openedOver: new Map(),
        ...(session === undefined ? {} : { session }),
      });
    }
    for (const [name, rec] of this.#targets(session)) {
      // Another tab's tape is that tab's journey, whatever else this step belongs to.
      if (isAmbient(name) && name !== ambient) {
        continue;
      }
      // The ambient tape is opened by the system and closed by nobody, so it is the one recording
      // with no human deciding when it has seen enough. Bounded here rather than left to grow for
      // the length of a daemon's life. Appending STOPS at the cap instead of dropping the oldest: a
      // flow replays from its FIRST step, so a tape missing its beginning is not a shorter journey,
      // it is a different one that starts in a state nothing established. A recording somebody
      // opened on purpose is not capped — they said when it starts and they say when it stops.
      if (isAmbient(name) && rec.steps.length >= AMBIENT_STEP_CAP) {
        continue;
      }
      // The Harness saves its own recordings. Taping its steps too saved every drive twice: once as
      // the Harness's flow and again, at session end, as a `drive-*` copy with a guessed name.
      if (isAmbient(name) && this.byHarness()) {
        continue;
      }
      // A step nobody marked ended where the next one began.
      const previous = rec.steps.at(-1);
      if (previous !== undefined && previous.endPage === undefined && step.page !== undefined) {
        previous.endPage = step.page;
      }
      // The route rides on the AMBIENT tape only: a recording somebody opened deliberately is
      // already one journey by construction, and stamping a route on its steps would change what a
      // deliberate recording contains.
      const taped = isAmbient(name) ? (forAmbient ?? step) : step;
      rec.steps.push(
        isAmbient(name) && (route !== undefined || mocked)
          ? {
              ...taped,
              ...(route === undefined ? {} : { route }),
              ...(mocked ? { mocked: true as const } : {}),
            }
          : taped,
      );
    }
  }

  /**
   * Add a consequence to the last captured step of every active recording.
   *
   * A separate `reticle_assert` after an act is how an agent proves what the act did, and it never
   * reached the recorder — only the act tools called `capture` — so the flow kept the click and lost
   * the proof. What the step already declared is kept; the new check joins it under `allOf`.
   */
  attachExpect(expect: Predicate, session?: string): void {
    if (this.#navigatedSinceStep) {
      return;
    }
    const mocked = this.#mocked.has(session ?? '');
    for (const [name, rec] of this.#targets(session)) {
      if (isAmbient(name) && name !== ambientRecordingOf(session)) {
        continue;
      }
      const last = rec.steps.at(-1);
      if (last === undefined) {
        continue;
      }
      // A proof read while mocks are active rests on mocked responses even when the act before it
      // ran unmocked, so the ambient step it joins is marked too (#1459).
      if (mocked && isAmbient(name)) {
        last.mocked = true;
      }
      const held = last.expect;
      if (held === undefined) {
        last.expect = expect;
      } else if (PredicateKind.ALL_OF === held.kind) {
        last.expect = { ...held, predicates: [...held.predicates, expect] };
      } else {
        last.expect = { kind: PredicateKind.ALL_OF, predicates: [held, expect] };
      }
    }
  }

  /**
   * A navigation happened. Navigating records no step, so until the next one is captured, a check
   * proved now is about the page the navigation opened, not about the last step — and kept on that
   * step, replay would ask it right after the click, of a page it was never true on.
   */
  markNavigated(): void {
    this.#navigatedSinceStep = true;
  }

  /**
   * The page the step just captured ended on, once its action settled.
   *
   * Fills only a step that has none, so calling it after an action that captured nothing leaves the
   * previous step's own answer alone.
   */
  markEnded(page: string | undefined, session?: string): void {
    if (page === undefined) {
      return;
    }
    for (const [name, rec] of this.#targets(session)) {
      if (isAmbient(name) && name !== ambientRecordingOf(session)) {
        continue;
      }
      const last = rec.steps.at(-1);
      if (last !== undefined && last.endPage === undefined) {
        last.endPage = page;
      }
    }
  }

  /**
   * Returns the active recording (cursor + steps) and clears it, or undefined if not recording.
   *
   * Closing a NESTED recording also rewrites its parents: the span this recording owned is replaced
   * in each still-open outer recording by one `invoke` step. That is the moment a sub-flow boundary
   * becomes knowable — the sub-journey is complete and it has a name, neither of which was true
   * when it started.
   *
   * Only recordings this one opened OVER are rewritten. Overlapping spans are not nesting: a
   * recording that began before this one did not contain it, and a document that invokes something
   * it never drove replays a journey nobody took.
   *
   * An ambient tape is never rewritten. It is saved on its own at session end, and nothing says the
   * recording closed inside it will ever be saved: its `invoke` would name no document (#2493).
   */
  stop(name: string): ActiveRecording | undefined {
    const rec = this.#active.get(name);
    this.#active.delete(name);
    if (rec === undefined) {
      return undefined;
    }
    for (const [outer, mark] of rec.openedOver) {
      const parent = this.#active.get(outer);
      // Gone already, or somehow shorter than when we started: leave it exactly as it is rather
      // than splice a range that no longer means what it meant.
      if (isAmbient(outer) || parent === undefined || parent.steps.length < mark) {
        continue;
      }
      parent.steps.splice(mark, parent.steps.length - mark, {
        tool: INVOKE_TOOL,
        args: { flow: name },
        stable: true,
        invoke: name,
      });
    }
    return rec;
  }

  saveCompiled(program: CompiledProgram): void {
    this.#compiled.set(program.name, program);
    this.#discarded.delete(program.name);
  }

  /** Drop a compiled program that a newer drive replaced with nothing worth keeping. */
  discardCompiled(name: string, reason: string | (() => string)): void {
    this.#compiled.delete(name);
    this.#discarded.set(name, reason);
  }

  discardReason(name: string): string | undefined {
    const reason = this.#discarded.get(name);
    return 'function' === typeof reason ? reason() : reason;
  }

  getCompiled(name: string): CompiledProgram | undefined {
    return this.#compiled.get(name);
  }

  active(): string[] {
    // One tab's tape is that tab's: the list names what somebody opened, and the plain tape as before.
    return [...this.#active.keys()].filter((name) => !name.startsWith(`${AMBIENT_RECORDING}:`));
  }

  /**
   * The ambient tape of one tab (or of steps no tab named), taken: what its session end saves.
   *
   * A session also ends when the app itself loads a page (a form post on a server-rendered app), and
   * the journey goes on in the page that loaded. A tape with no check is not saved, so the next
   * page's tape starts with a copy of it: a fill and the submit that proves it are then one flow, not
   * a fill that is dropped and a submit on an empty form. When Reticle navigated away, the agent
   * started a new journey, and nothing is carried.
   * ponytail: only a tape with NO check is carried; unchecked steps after a check stay behind.
   * ponytail: kept for the last CARRY_CAP ended pages; a tab that never loads a successor drops them.
   */
  takeAmbient(session: string | undefined): ActiveRecording | undefined {
    const tape = this.stop(ambientRecordingOf(session));
    const unchecked = tape !== undefined && !tape.steps.some(isChecked);
    if (tape === undefined || session === undefined || this.#navigatedSinceStep || !unchecked) {
      return tape;
    }
    // The next page may already have a tape: its step was recorded before this session ended.
    const next = this.successorOf(session);
    const nextTape = next === undefined ? undefined : this.#active.get(ambientRecordingOf(next));
    if (nextTape !== undefined) {
      nextTape.steps.unshift(...tape.steps);
      return tape;
    }
    this.#carried.set(session, [...tape.steps]);
    while (this.#carried.size > CARRY_CAP) {
      const oldest = this.#carried.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#carried.delete(oldest);
    }
    return tape;
  }

  /** The ambient tape of one tab as it is now, left in place: what session end saves if it ends now. */
  peekAmbient(
    session: string | undefined,
  ): { readonly steps: readonly RecordedStep[]; readonly startPath?: string } | undefined {
    return this.#active.get(ambientRecordingOf(session));
  }

  /**
   * Names of recordings that have been STOPPED and compiled.
   *
   * The mirror of `active()`, and needed for the same defaulting: after `reticle_record stop` a
   * recording is no longer active, so resolving "the obvious one" from `active()` finds nothing.
   * Saving it then demanded the exact name back from the caller, which is a thing to remember for
   * no reason when exactly one recording exists.
   */
  compiled(): string[] {
    return [...this.#compiled.keys()];
  }
}
