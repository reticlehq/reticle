import { HumanControlKind, SessionState, type HumanControlData } from '@reticlehq/core';
import { inboxEntryFor } from './human-input.js';

/** Live-control: a human note queued for the agent, stamped with session-relative elapsed time. */
/** A structured answer to an agent's ask, kept beside its guidance text. */
export interface InboxAnswer {
  askId: string;
  value?: string | string[];
  skipped?: boolean;
}

/** What LiveControl invokes on its owning session when a human control mutates state or inbox. */
export interface ControlTarget {
  setState(next: SessionState): void;
  pushMessage(text: string, extra?: Pick<InboxMessage, 'answer' | 'changes'>): void;
}

export interface InboxMessage {
  text: string;
  t: number;
  /** Set when the person answered an ask: the agent matches it by `askId`. */
  answer?: InboxAnswer;
  /** Set when the person handed back: what they changed while they had the controls. */
  changes?: string[];
  /** Set once an agent's tool call took it: what lets the HUD say "Seen" and never before. */
  seen?: boolean;
  /** The agent whose call took it, when the daemon knows. */
  by?: string;
}

/**
 * The human-in-the-loop half of a session: its lifecycle state, and the one-way inbox a person uses
 * to talk to the agent driving their browser.
 *
 * Server-owned on purpose — a paused session has to stay paused even if the page reloads, so this
 * cannot live in the tab. Split out of Session because it shares nothing with the transport, the
 * ring buffer, or the journal: it is state a HUMAN changes, on a human's timescale, while everything
 * else in Session is driven by the event stream.
 */
/**
 * How many delivered messages a session remembers.
 *
 * Enough that an agent picking up a long session can see what was said; bounded because a session
 * can run for hours and this is a convenience, not a record.
 */
const HISTORY_CAP = 200;

export class LiveControl {
  #state: SessionState = SessionState.ACTIVE;
  #sharedDriver = false;
  #pausedByTakeover = false;
  readonly #inbox: InboxMessage[] = [];
  /**
   * Everything the human has said this session, delivered or not.
   *
   * The inbox has TWO consumers — the control envelope on every tool result, and the explicit
   * message poll — and `drain` is destructive, so whichever ran first took the message and the other
   * reported an empty queue. That produced a confident "no messages from the human since the last
   * poll" about a message the human had definitely sent, with no way for the agent to tell the
   * difference and no acknowledgement for the person who typed it.
   *
   * Delivered-once stays: a guidance hint that repeats every turn is noise. This only stops the
   * delivery from being the same event as the forgetting.
   */
  readonly #history: InboxMessage[] = [];

  state(): SessionState {
    return this.#state;
  }

  isPaused(): boolean {
    return this.#state === SessionState.PAUSED;
  }

  isEnded(): boolean {
    return this.#state === SessionState.ENDED;
  }

  /** Set the lifecycle state. Echoing it to the presenter is the caller's job (one push per change). */
  setState(next: SessionState): void {
    if (SessionState.PAUSED !== next) {
      this.#pausedByTakeover = false;
    }
    this.#state = next;
  }

  /** Whether another automation driver shares this tab (ignores automatic takeover pauses). */
  sharedDriver(): boolean {
    return this.#sharedDriver;
  }

  /** Set whether another driver shares this tab; resumes via `target` if a takeover pause clears. */
  setSharedDriver(shared: boolean, target?: Pick<ControlTarget, 'setState'>): void {
    this.#sharedDriver = shared;
    if (shared && this.#pausedByTakeover && this.isPaused()) {
      this.#pausedByTakeover = false;
      target?.setState(SessionState.ACTIVE);
    }
  }

  /** True when a control must be dropped (takeover while another driver shares this tab). */
  ignores(data: HumanControlData): boolean {
    return this.#sharedDriver && HumanControlKind.TAKEOVER === data.kind;
  }

  /** Apply a human control: invoke `target` on a real state transition and on a queued note. */
  applyControl(data: HumanControlData, target: ControlTarget): void {
    if (this.ignores(data)) {
      return;
    }
    const next = this.nextStateFor(data);
    if (next !== undefined) {
      this.#pausedByTakeover =
        SessionState.PAUSED === next && HumanControlKind.TAKEOVER === data.kind;
      target.setState(next);
    }
    const entry = inboxEntryFor(data);
    if (entry !== undefined) {
      target.pushMessage(entry.text, entry);
    }
  }

  /** Queue a human note. Empty/whitespace-only text is ignored so a stray enter cannot spam the agent. */
  push(text: string, t: number, extra?: Pick<InboxMessage, 'answer' | 'changes'>): void {
    const trimmed = text.trim();
    if (0 === trimmed.length) {
      return;
    }
    const message: InboxMessage = {
      text: trimmed,
      t,
      ...(extra?.answer === undefined ? {} : { answer: extra.answer }),
      ...(extra?.changes === undefined ? {} : { changes: extra.changes }),
    };
    this.#inbox.push(message);
    this.#history.push(message);
    if (this.#history.length > HISTORY_CAP) {
      this.#history.splice(0, this.#history.length - HISTORY_CAP);
    }
  }

  /**
   * Everything the human has said this session, including what has already been delivered.
   *
   * Read-only and non-destructive by design — this is the answer to "did the human say anything
   * while I was away", which a destructive drain can never give twice.
   */
  history(): readonly InboxMessage[] {
    return this.#history;
  }

  /**
   * Return the queued notes AND clear them — delivered once, so a hint never repeats. Each is marked
   * seen (by `by` when known) on the same object the history holds, so the HUD can show it.
   */
  drain(by?: string): InboxMessage[] {
    const taken = this.#inbox.splice(0, this.#inbox.length);
    for (const message of taken) {
      message.seen = true;
      if (by !== undefined) {
        message.by = by;
      }
    }
    return taken;
  }

  /** Diagnostic read of the inbox depth (does not clear). */
  size(): number {
    return this.#inbox.length;
  }

  /**
   * The state a human control should move this session to, or undefined for "no change".
   *
   * Returning the decision rather than applying it keeps the ONE-PUSH-PER-TRANSITION rule enforceable
   * by the caller: a no-op (resume while already active, pause after end) yields undefined and so
   * cannot emit a presenter push. `ended` is terminal — pause and resume after it do nothing.
   */
  nextStateFor(data: HumanControlData): SessionState | undefined {
    if (this.isEnded() || this.ignores(data)) {
      return undefined;
    }
    switch (data.kind) {
      case HumanControlKind.PAUSE:
      case HumanControlKind.TAKEOVER:
        return this.isPaused() ? undefined : SessionState.PAUSED;
      case HumanControlKind.RESUME:
      case HumanControlKind.HANDBACK:
        return this.#state === SessionState.ACTIVE ? undefined : SessionState.ACTIVE;
      case HumanControlKind.END:
        return SessionState.ENDED;
      default:
        return undefined;
    }
  }
}
