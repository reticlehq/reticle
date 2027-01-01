import {
  ActionType,
  EventAttribution,
  REDACTED_VALUE,
  JOURNAL_FILE_VERSION,
  type DrivenBy,
  type JournalAction,
  type JournalWriteLoss,
  type ReticleEvent,
} from '@reticlehq/core';
import { isSelfObservation } from './self-observation.js';
import { currentDrivenBy } from '@/hooks/driven-by.js';
import { callerClientName } from '@/hooks/coding-agents.js';
import { log } from '@/log.js';
import { runLedger } from '@/judgement/runs/run-ledger.js';

/**
 * Logged the FIRST time a journal write is lost, and never again for that recorder.
 *
 * The swallow stays — a failed local journal write must never break a live session, and a tool call
 * is not the place to learn the disk is full. But a loss that says nothing is how a journal wrote
 * nothing for a whole session while the session reported healthy and reads kept answering from the
 * in-memory cache. Once per recorder, on the existing daemon-log channel: enough to find in the
 * daemon log when somebody asks why a journal file is short, quiet enough that a full disk does not
 * produce one line per batch.
 */
const JOURNAL_WRITE_LOST = 'journal_write_lost';

/** The actions whose arguments carry what was typed. A paste and an insert carry typed text too. */
const TYPING_ACTIONS: ReadonlySet<string> = new Set([
  ActionType.FILL,
  ActionType.TYPE,
  ActionType.INSERT_TEXT,
  ActionType.PASTE,
]);
const TYPED_KEYS = ['value', 'text'] as const;

/**
 * The arguments as the journal keeps them: every typed value replaced, at any depth (a sequence's
 * steps too). A fill's arguments kept a typed password in clear in `actions.jsonl`; the page cannot
 * tell the daemon which field was secret before the call is written, and nothing reads a typed value
 * back from the journal — the run fold reads the ref, the target and the action — so none is kept.
 */
export function withoutTypedInput(args: unknown): unknown {
  if (Array.isArray(args)) {
    return args.map(withoutTypedInput);
  }
  if ('object' !== typeof args || null === args) {
    return args;
  }
  const record = args as Record<string, unknown>;
  const typing = TYPING_ACTIONS.has(String(record['action']));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const typed =
      typing && (TYPED_KEYS as readonly string[]).includes(key) && 'string' === typeof value;
    out[key] = typed ? REDACTED_VALUE : withoutTypedInput(value);
  }
  if (typing && 'object' === typeof record['args'] && null !== record['args']) {
    const inner = { ...(record['args'] as Record<string, unknown>) };
    for (const key of TYPED_KEYS) {
      if ('string' === typeof inner[key]) {
        inner[key] = REDACTED_VALUE;
      }
    }
    out['args'] = inner;
  }
  return out;
}

/** Where a recorder persists. `SessionJournal` satisfies this structurally. */
export interface JournalSink {
  appendEvents(events: readonly ReticleEvent[]): Promise<void>;
  appendAction(action: JournalAction): Promise<void>;
}

/**
 * What a durable read could NOT produce — the report that travels beside the events.
 *
 * The journal is append-only and one session's file is never pruned, so a long-lived session's
 * ledger outgrows what a JavaScript string can hold and the read has to stop somewhere; and what a
 * reader keeps across many reads has to stop somewhere too. Where it stopped is not a detail: an
 * agent reading a short answer it cannot tell apart from a complete one is the false green this
 * whole layer exists to prevent. Absent means nothing was lost.
 */
export interface JournalReadLoss {
  /**
   * Journal bytes not represented in the answer — skipped past by a read that would have exceeded
   * its ceiling, plus the bytes of records evicted after parsing. A floor, not a total: the record
   * straddling a cut is discarded with them and is not counted here.
   */
  droppedBytes: number;
  /** Parsed records evicted from the retained set. Exact, unlike `droppedBytes`. */
  droppedEvents: number;
  /**
   * Latest `t` the loss can reach, inclusive: a parsed record that was evicted, or the bound of a
   * byte cut. Omitted while a cut has no bound, which means every window is lost. A cut has no
   * bound until a record after it is parsed, and none at all when the clock can have started
   * again across it.
   */
  lostThroughT?: number;
  /** Human-and-agent readable summary. Present so a consumer never has to compose one. */
  note: string;
}

/** Read side of the durable journal — the fall-through source when the ring buffer has evicted. */
export interface JournalReader {
  readEvents(): Promise<ReticleEvent[]>;
  /**
   * The action ledger. Optional because a test double is a partial reader, and nothing that only
   * needs events should be forced to grow a second method to satisfy the type.
   */
  readActions?(): Promise<JournalAction[]>;
  /**
   * What the reads so far could not reach. Optional on the same reasoning as `readActions`: a reader
   * that omits it declares no loss, which is the behaviour every partial double already had.
   */
  readLoss?(): JournalReadLoss | undefined;
  /**
   * What the WRITER could not put on disk: the ledger's closure report, when its byte ceiling
   * refused a batch. `undefined` means nothing was refused.
   *
   * Optional for the same reason `readActions` is, and absence means NOT MEASURED rather than "no
   * loss" — a reader that cannot answer must not be made to answer "clean". The separate question
   * of what a bounded READ declined to hand back belongs to the reader that bounded it; this one is
   * only ever about writes that never happened.
   */
  readWriteLoss?(): Promise<JournalWriteLoss | undefined>;
  /**
   * How big the event ledger is right now, and the ceiling it is measured against.
   *
   * Synchronous and cached: the size is already tracked for the cap, so reporting it costs a field
   * read. Optional on the same reasoning as `readActions` -- a partial double declares no size,
   * and a caller reads that as "not measured" rather than "empty".
   *
   * It is reported at all because nothing reported it. A repeating uncaught error wrote one
   * session's ledger without limit, and neither the daemon nor
   * `doctor` nor any health counter said a word; the user found out when the disk was full (#986).
   * The cap that now bounds this is only half an answer -- a ledger silently approaching it is
   * still a dev tool writing hard to somebody's repo directory.
   */
  ledger?(): JournalLedgerSize | undefined;
}

/** The event ledger's size on disk against the ceiling that will refuse it. */
export interface JournalLedgerSize {
  /** Bytes of `events.jsonl` on disk. */
  bytes: number;
  /** The ceiling that refuses the next batch past it. */
  capBytes: number;
}

interface JournalRecorderOptions {
  /** Injected elapsed-ms clock (never read from Date here — the clock-injection rule). */
  now: () => number;
  /** Flush the pending-event batch once this many accumulate. */
  flushAt?: number;
  /** The session this journal belongs to, so the run ledger can tell one tab's checks from another's. */
  sessionId?: string;
}

const DEFAULT_FLUSH_AT = 64;

interface ActiveAction {
  actionId: string;
  tool: string;
  args: Record<string, unknown>;
  tStart: number;
  /** Read at dispatch, where the Harness's context is still on the stack. */
  drivenBy: DrivenBy | undefined;
  /** The MCP client the call came from, when one can be named. */
  agent: string | undefined;
  seqFrom?: number;
  seqTo?: number;
}

/**
 * Owns action-window attribution and batched, order-preserving journaling — the durable half of the
 * causal spine, kept out of Session so neither file bloats. Every stamped event is `observe`d: if an
 * action is active (dispatch→settle), the event is attributed to it (`attribution:"window"` — a time
 * heuristic, never presented as dataflow truth) and its seq folds into the action's range. Writes are
 * serialized on one chain so `events.jsonl` never interleaves and an action is always persisted after
 * the events it closed. Sink writes are best-effort: a failed local journal write must never break the
 * live session, so errors are swallowed.
 */
export class JournalRecorder {
  readonly #sink: JournalSink;
  readonly #now: () => number;
  readonly #flushAt: number;
  readonly #sessionId: string | undefined;
  #pending: ReticleEvent[] = [];
  #active: ActiveAction | undefined;
  #chain: Promise<void> = Promise.resolve();
  #lossReported = false;

  constructor(sink: JournalSink, options: JournalRecorderOptions) {
    this.#sink = sink;
    this.#now = options.now;
    this.#flushAt = options.flushAt ?? DEFAULT_FLUSH_AT;
    this.#sessionId = options.sessionId;
  }

  /**
   * Attribute (if an action is active), enqueue for journaling, and return the possibly-stamped event.
   *
   * Reticle fetching its own SDK is attributed and returned like anything else but never written to
   * disk. That is a decision about what is worth KEEPING, so it is taken here, where the journal is
   * written, and not in a reader: a reader that hid these would leave the bytes on disk and the
   * cost unpaid, and a second reader would still find them and disagree about what happened.
   */
  observe(event: ReticleEvent): ReticleEvent {
    let out = event;
    const active = this.#active;
    if (active !== undefined) {
      out = { ...event, actionId: active.actionId, attribution: EventAttribution.WINDOW };
      if ('number' === typeof event.seq) {
        active.seqFrom =
          active.seqFrom === undefined ? event.seq : Math.min(active.seqFrom, event.seq);
        active.seqTo = active.seqTo === undefined ? event.seq : Math.max(active.seqTo, event.seq);
      }
    }
    // Attribution above still runs, and the return value is what the live ring buffer stores — the
    // session keeps seeing this event. What is declined is the DURABLE copy: see isSelfObservation.
    if (!isSelfObservation(out)) {
      this.#pending.push(out);
      if (this.#pending.length >= this.#flushAt) {
        this.#enqueueFlush();
      }
    }
    return out;
  }

  /** Open an attribution window. One action is active at a time (the agent drives sequentially). */
  beginAction(actionId: string, tool: string, args: Record<string, unknown>): void {
    this.#active = {
      actionId,
      tool,
      args: withoutTypedInput(args) as Record<string, unknown>,
      tStart: this.#now(),
      drivenBy: currentDrivenBy(),
      agent: callerClientName(),
    };
  }

  /** Close the active window: persist its buffered events, then the action record. No-op if none active. */
  finishAction(effect?: unknown, settled?: boolean, settledInMs?: number): void {
    const active = this.#active;
    if (active === undefined) {
      return;
    }
    this.#active = undefined;
    const action: JournalAction = {
      v: JOURNAL_FILE_VERSION,
      actionId: active.actionId,
      tool: active.tool,
      args: active.args,
      effect,
      settled,
      settledInMs,
      seqRange:
        active.seqFrom === undefined || active.seqTo === undefined
          ? undefined
          : { from: active.seqFrom, to: active.seqTo },
      tRange: { from: active.tStart, to: this.#now() },
      at: active.tStart,
      ...(active.drivenBy === undefined ? {} : { drivenBy: active.drivenBy }),
      ...(active.agent === undefined ? {} : { agent: active.agent }),
    };
    // The agent's own verdicts make its run's report; the ledger ignores the Harness's.
    runLedger.verdict(action, this.#sessionId);
    this.#enqueueFlush();
    this.#chain = this.#chain
      .then(() => this.#sink.appendAction(action))
      .catch((error: unknown) => this.#reportLoss(error));
  }

  /**
   * Append one action record for a tool that PROVED something without driving the page.
   *
   * `reticle_assert` produces a verdict and moves nothing, so it must never open an attribution
   * window: while one is open every observed event is stamped with that action's id, and stamping
   * ambient traffic with an assertion's id would manufacture a causal link that does not exist —
   * exactly what `EventAttribution.WINDOW` is carefully labelled to avoid claiming. So this writes
   * the record and leaves `#active` precisely as it found it: an act window open across an assert
   * keeps attributing to itself, which is the truth of what caused those events.
   *
   * `settled` is left unset for the same reason — nothing was dispatched, so there is no settle
   * outcome to report, and the run fold skips actions that state none rather than inventing one.
   *
   * Ordering rides the same chain as `finishAction`: buffered events flush first, so a record is
   * always persisted after the events that preceded it. Records land in the order verdicts were
   * REACHED, so an assert taken mid-window is written before the act it interrupted.
   */
  recordAction(
    actionId: string,
    tool: string,
    args: Record<string, unknown>,
    effect?: unknown,
  ): void {
    const at = this.#now();
    const action: JournalAction = {
      v: JOURNAL_FILE_VERSION,
      actionId,
      tool,
      args: withoutTypedInput(args) as Record<string, unknown>,
      effect,
      // No window was opened, so no event carries this id: `seqRange` is omitted rather than
      // invented, because any range here would claim an attribution that never happened. `tRange` is
      // required by the schema and the honest value is the instant the verdict was recorded — a span
      // of zero, which is exactly how much time this action attributed events over.
      tRange: { from: at, to: at },
      at,
      ...((): { drivenBy?: DrivenBy } => {
        const by = currentDrivenBy();
        return by === undefined ? {} : { drivenBy: by };
      })(),
      ...((): { agent?: string } => {
        const agent = callerClientName();
        return agent === undefined ? {} : { agent };
      })(),
    };
    // The agent's own verdicts make its run's report; the ledger ignores the Harness's.
    runLedger.verdict(action, this.#sessionId);
    this.#enqueueFlush();
    this.#chain = this.#chain
      .then(() => this.#sink.appendAction(action))
      .catch((error: unknown) => this.#reportLoss(error));
  }

  /** Persist any buffered events now (call on session end). Awaits the write chain to settle. */
  async flush(): Promise<void> {
    this.#enqueueFlush();
    await this.#chain;
  }

  #enqueueFlush(): void {
    if (0 === this.#pending.length) {
      return;
    }
    const batch = this.#pending;
    this.#pending = [];
    this.#chain = this.#chain
      .then(() => this.#sink.appendEvents(batch))
      .catch((error: unknown) => this.#reportLoss(error));
  }

  /** Swallow a lost write, but say so once. See JOURNAL_WRITE_LOST. */
  #reportLoss(error: unknown): void {
    if (this.#lossReported) {
      return;
    }
    this.#lossReported = true;
    log(JOURNAL_WRITE_LOST, { error: error instanceof Error ? error.message : String(error) });
  }
}
