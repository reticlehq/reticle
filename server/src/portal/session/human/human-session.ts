import { type HumanControlData, type PresenterTone, type SessionState } from '@reticlehq/core';
import { LiveControl, type InboxMessage } from './live-control.js';
import { inboxEntryFor } from './human-input.js';
import { ReviewStore, type ReviewMark } from './review-store.js';
import { projectReviews } from './notes-ledger.js';

/** The inbox and controls belong to one tab. Review marks belong to its project. */
export abstract class HumanSession {
  abstract pushMessage(text: string, extra?: Pick<InboxMessage, 'answer' | 'changes'>): void;
  abstract pushPresenter(state: SessionState, text?: string, tone?: PresenterTone): void;

  readonly #live = new LiveControl();
  #review = new ReviewStore();
  #root: string | undefined;

  protected get live(): LiveControl {
    return this.#live;
  }

  protected get review(): ReviewStore {
    return this.#review;
  }

  /** The bridge stamps this directory after HELLO and again if the page adopts a project. */
  get artifactRoot(): string | undefined {
    return this.#root;
  }

  set artifactRoot(root: string | undefined) {
    this.stampArtifactRoot(root, { shareReviews: true });
  }

  /** A fallback for other artifacts does not grant access to the human's notes. */
  stampArtifactRoot(root: string | undefined, options: { shareReviews: boolean }): void {
    this.#root = root;
    if (options.shareReviews && root !== undefined && root.length > 0) {
      this.#review = projectReviews(root);
    } else {
      this.#review = new ReviewStore();
    }
  }

  // ── Live-control: state machine + human→agent inbox (server-owned) ───────────────

  getState(): SessionState {
    return this.#live.state();
  }

  isPaused(): boolean {
    return this.#live.isPaused();
  }

  isEnded(): boolean {
    return this.#live.isEnded();
  }

  /**
   * Set the lifecycle state and echo it to the panel in ONE PRESENTER push. The SOLE pusher of
   * PRESENTER for a transition. Optional `text` rides the same push (e.g. an end-of-session
   * summary) so a transition never emits two PRESENTER commands.
   */
  setState(next: SessionState, text?: string, tone?: PresenterTone): void {
    this.#live.setState(next);
    this.pushPresenter(next, text, tone);
  }

  /** Diagnostic read of the inbox depth (does not clear). */
  inboxSize(): number {
    return this.#live.size();
  }

  /** Everything the human has said this session, delivered or not. Never clears. */
  inboxHistory(): readonly InboxMessage[] {
    return this.#live.history();
  }

  // ── Human review marks: the "annotate the bug where you see it" inbox (server-owned) ──────────

  /** Human marks still awaiting a fix (oldest first). Reading does not consume — resolveMark does. */
  pendingMarks(): ReviewMark[] {
    return this.#review.pending();
  }

  /** Full mark history (pending + resolved), oldest first. */
  allMarks(): ReviewMark[] {
    return this.#review.all();
  }

  /** Count of pending marks — surfaced as the panel badge / a session-health hint. */
  pendingMarkCount(): number {
    return this.#review.pendingCount();
  }

  /** Retire a mark the agent fixed. True on a real pending → resolved transition; false otherwise. */
  resolveMark(id: string): boolean {
    return this.#review.resolve(id);
  }

  /**
   * Apply a narrowed human control. LiveControl decides the transition; this applies it, so a real
   * change pushes exactly one PRESENTER command and a no-op pushes none.
   */
  applyHumanControl(data: HumanControlData): void {
    const next = this.#live.nextStateFor(data);
    if (next !== undefined) {
      this.setState(next);
    }
    const entry = inboxEntryFor(data); // a message, an answer, a takeover or a handback
    if (entry !== undefined) {
      this.pushMessage(entry.text, entry);
    }
  }
}
