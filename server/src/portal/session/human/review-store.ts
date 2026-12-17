import { MarkStatus, type HumanMarkData, type MarkAnchorStrategy } from '@reticlehq/core';

/**
 * One human review mark: a mistake a human flagged on the running page, pinned to an element, ready
 * for the agent to drain and fix. The wire payload (HumanMarkData) plus a server-assigned id, the
 * session-relative time it landed, and its lifecycle status.
 */
export interface ReviewMark {
  id: string;
  note: string;
  /** Re-resolvable element anchor (auto-anchor string). */
  anchor: string;
  strategy: MarkAnchorStrategy;
  label?: string;
  /** Source file:line the agent should open to fix it, when the framework stamped one. */
  source?: { file: string; line: number };
  route?: string;
  /** Session-relative ms the mark was made (injected clock at the call site — never read here). */
  at: number;
  status: MarkStatus;
}

/** Normalize optional fields the same way for a live mark and a note from disk. */
export function reviewMark(
  data: HumanMarkData,
  id: string,
  at: number,
  status: MarkStatus,
): ReviewMark {
  const mark: ReviewMark = {
    id,
    note: data.note,
    anchor: data.anchor,
    strategy: data.strategy,
    at,
    status,
  };
  if (data.label !== undefined) {
    mark.label = data.label;
  }
  if (data.source !== undefined) {
    mark.source = data.source;
  }
  if (data.route !== undefined) {
    mark.route = data.route;
  }
  return mark;
}

/** Prefix on review-mark ids (m1, m2, …) — distinguishes them from command ids. */
const MARK_ID_PREFIX = 'm';

/** Only unbound sessions use process-local ids. A reload must not reuse another tab's id. */
let nextMarkId = 0;

/** Tests only — assertions on `m1` must not depend on which test ran first. */
export function resetMarkIdsForTest(): void {
  nextMarkId = 0;
}

/** What `resolve` actually did, including WHICH mark — so a caller can verify it hit the right one. */
interface ResolveOutcome {
  resolved: boolean;
  id: string;
  /** The retired mark's note. Absent when nothing was resolved. */
  note?: string;
}

/** A project identifies a note by its content and keeps a bounded history across sessions. */
interface ProjectHistory {
  marks: ReviewMark[];
  idFor: (data: HumanMarkData) => string;
  limit: number;
}

/** Reading does not consume a mark. Only an explicit resolution retires it. */
export class ReviewStore {
  readonly #marks: ReviewMark[];

  readonly #onChange: ((marks: ReviewMark[]) => void) | undefined;
  readonly #project: ProjectHistory | undefined;

  constructor(onChange?: (marks: ReviewMark[]) => void, project?: ProjectHistory) {
    this.#onChange = onChange;
    this.#project = project;
    this.#marks = project?.marks ?? [];
  }

  /** Store a new mark (status pending) stamped with the caller-supplied session-relative time. */
  add(data: HumanMarkData, at: number): ReviewMark {
    return this.#store(data, at, MarkStatus.PENDING);
  }

  /** Keep the status of a mark when its tab adopts a project. */
  adopt(mark: ReviewMark): string {
    return this.#store(mark, mark.at, mark.status).id;
  }

  #store(data: HumanMarkData, at: number, status: MarkStatus): ReviewMark {
    const id = this.#project?.idFor(data) ?? MARK_ID_PREFIX + String(++nextMarkId);
    if (this.#project !== undefined) {
      // The ledger keeps one copy of each note. Pinning it again reopens it.
      const previous = this.#marks.findIndex((mark) => mark.id === id);
      if (previous >= 0) {
        this.#marks.splice(previous, 1);
      } else if (this.#marks.length >= this.#project.limit) {
        this.#marks.shift();
      }
    }
    const mark = reviewMark(data, id, at, status);
    this.#marks.push(mark);
    this.#onChange?.([mark]);
    return mark;
  }

  /** All marks still awaiting a fix, oldest first. Reading never consumes — resolve retires a mark. */
  pending(): ReviewMark[] {
    return this.#marks.filter((m) => m.status === MarkStatus.PENDING).map((m) => ({ ...m }));
  }

  /** Count of pending marks, for the panel badge / diagnostics. */
  pendingCount(): number {
    return this.#marks.reduce((n, m) => (m.status === MarkStatus.PENDING ? n + 1 : n), 0);
  }

  /** Full history (pending + resolved), oldest first. */
  all(): ReviewMark[] {
    return this.#marks.map((m) => ({ ...m }));
  }

  /**
   * Retire a mark the agent has fixed. Returns true on a genuine pending → resolved transition,
   * false for an unknown id or an already-resolved mark (so resolve is idempotent).
   */
  resolve(id: string): boolean {
    return this.resolveDetail(id).resolved;
  }

  /**
   * Resolve, and say WHICH mark was retired.
   *
   * The bare boolean is what made the misattribution silent: `{"resolved":true}` is equally
   * consistent with "I retired the bug you fixed" and "I retired somebody else's". Echoing the note
   * lets a caller check the answer against what it believed it was resolving, which is exactly what
   * the agent that hit this asked for — it had been re-reading the whole list after every resolve
   * and hand-diffing the notes to get the same assurance.
   */
  resolveDetail(id: string): ResolveOutcome {
    const mark = this.#marks.find((m) => m.id === id);
    if (mark === undefined || mark.status === MarkStatus.RESOLVED) {
      return { resolved: false, id };
    }
    mark.status = MarkStatus.RESOLVED;
    this.#onChange?.([mark]);
    return { resolved: true, id, note: mark.note };
  }
}
