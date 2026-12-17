import { type HumanControlData, type PresenterTone, type SessionState } from '@reticlehq/core';
import { LiveControl, type InboxMessage } from './live-control.js';
import { inboxEntryFor } from './human-input.js';
import { ReviewStore, type ReviewMark } from './review-store.js';
import { projectReviews, recordNotes } from './notes-ledger.js';

/** The inbox and controls belong to one tab. Review marks belong to its project. */
export abstract class HumanSession {
  abstract pushMessage(text: string, extra?: Pick<InboxMessage, 'answer' | 'changes'>): void;
  abstract pushPresenter(state: SessionState, text?: string, tone?: PresenterTone): void;

  readonly #live = new LiveControl();
  #root: string | undefined;
  #fallbackNotesRoot: string | undefined;
  #sharedReviews = false;
  #review = this.#tabReviews();
  readonly #adoptedIds = new Map<string, string>();

  #tabReviews(): ReviewStore {
    return new ReviewStore((marks) => {
      recordNotes(this.#fallbackNotesRoot, marks, 'unassigned');
    });
  }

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
  stampArtifactRoot(
    root: string | undefined,
    options: { shareReviews: boolean; persistUnassigned?: boolean },
  ): void {
    this.#root = root;
    this.#fallbackNotesRoot = true === options.persistUnassigned ? root : undefined;
    if (options.shareReviews && root !== undefined && root.length > 0) {
      const next = projectReviews(root);
      if (next !== this.#review) {
        this.#adoptedIds.clear();
        if (!this.#sharedReviews) {
          for (const mark of this.#review.all()) {
            this.#adoptedIds.set(mark.id, next.adopt(mark));
          }
        }
        this.#review = next;
      }
      this.#sharedReviews = true;
    } else if (this.#sharedReviews) {
      this.#adoptedIds.clear();
      this.#review = this.#tabReviews();
      this.#sharedReviews = false;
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

  /** Match a mark by its current id or the id returned before project adoption. */
  findMark(id: string): ReviewMark | undefined {
    const currentId = this.#adoptedIds.get(id) ?? id;
    return this.#review.all().find((mark) => mark.id === currentId);
  }

  /** Count of pending marks — surfaced as the panel badge / a session-health hint. */
  pendingMarkCount(): number {
    return this.#review.pendingCount();
  }

  /** Retire a mark the agent fixed. True on a real pending → resolved transition; false otherwise. */
  resolveMark(id: string): boolean {
    return this.#review.resolve(this.#adoptedIds.get(id) ?? id);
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
