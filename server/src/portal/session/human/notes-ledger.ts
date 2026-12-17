import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { HumanMarkDataSchema, MarkStatus, ReticleDir, type HumanMarkData } from '@reticlehq/core';
import { reviewMark, ReviewStore, type ReviewMark } from './review-store.js';

/** One note as it lands on disk: the mark without its session-local id and clock. */
const StoredNoteSchema = HumanMarkDataSchema.extend({ status: z.nativeEnum(MarkStatus) });
type StoredNote = z.infer<typeof StoredNoteSchema>;

/** What `.reticle/notes.json` holds. Keyed by content, so a note survives the session it was made in. */
export interface NotesFile {
  notes: Record<string, StoredNote>;
}

/** Enough for a project's review history; the oldest fall off first. */
const MAX_NOTES = 500;

type NoteIdentity = Pick<HumanMarkData, 'route' | 'anchor' | 'note'>;

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function legacyKey(mark: NoteIdentity): string {
  return digest(`${mark.route ?? ''}\n${mark.anchor}\n${mark.note}`);
}

/** Preserve the ledger key unless a newline makes the first two fields ambiguous. */
export function noteKey(mark: NoteIdentity): string {
  const route = mark.route ?? '';
  if (route.includes('\n') || mark.anchor.includes('\n')) {
    return digest(JSON.stringify([route, mark.anchor, mark.note]));
  }
  return legacyKey(mark);
}

/** Store fallback notes for dashboard sync without restoring them into a project review. */
function unassignedNoteKey(mark: NoteIdentity): string {
  return digest(JSON.stringify(['unassigned', noteKey(mark)]));
}

const LedgerSchema = z.object({ notes: z.record(z.string(), z.unknown()) });

/** Only a missing file means an empty ledger. Do not overwrite one we could not read. */
function read(path: string): NotesFile | undefined {
  try {
    const { notes } = LedgerSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    const valid: NotesFile = { notes: {} };
    for (const [key, row] of Object.entries(notes).slice(-MAX_NOTES)) {
      const parsed = StoredNoteSchema.safeParse(row);
      if (parsed.success) {
        const canonical = noteKey(parsed.data);
        if (unassignedNoteKey(parsed.data) === key) {
          valid.notes[key] = parsed.data;
        } else if (canonical === key || legacyKey(parsed.data) === key) {
          valid.notes[canonical] = parsed.data;
        }
      }
    }
    return valid;
  } catch (error) {
    if (error instanceof Error && 'code' in error && 'ENOENT' === error.code) {
      return { notes: {} };
    }
    return undefined;
  }
}

/** Open a fresh view of the existing ledger. Never trust an id or clock from disk. */
export function openProjectReviews(directory: string): ReviewStore {
  const root = resolve(directory);
  // Keep the platform's content keys private to the file. The same note in a different
  // checkout must have a different id, even when both checkouts share a projectId.
  const idFor = (note: HumanMarkData): string =>
    'm-' +
    createHash('sha256')
      .update(JSON.stringify([root, noteKey(note)]))
      .digest('hex')
      .slice(0, 20);
  const held = read(join(root, ReticleDir.NOTES_FILE))?.notes ?? {};
  // A restored mark predates this session, so it has no session-relative time.
  const marks = Object.entries(held)
    .filter(([key, note]) => key === noteKey(note))
    .map(([, note]) => reviewMark(note, idFor(note), 0, note.status));
  // Retry failed changes on the next edit. Do not overwrite unrelated notes on disk.
  let unsaved: ReviewMark[] = [];
  const save = (changes: ReviewMark[]): void => {
    const pending = new Set([...unsaved, ...changes]);
    const batch = marks.filter((mark) => pending.has(mark));
    unsaved = recordNotes(root, batch) ? [] : batch;
  };
  return new ReviewStore(save, { marks, idFor, limit: MAX_NOTES });
}

// Tabs in the same project must see each other's resolutions. Do not keep their text
// alive after the last session goes away, or read a file on every session.info() call.
const projects = new Map<string, WeakRef<ReviewStore>>();

export function projectReviews(directory: string): ReviewStore {
  const root = resolve(directory);
  const current = projects.get(root)?.deref();
  if (current !== undefined) {
    return current;
  }
  for (const [path, ref] of projects) {
    if (ref.deref() === undefined) {
      projects.delete(path);
    }
  }
  const store = openProjectReviews(root);
  projects.set(root, new WeakRef(store));
  return store;
}

/**
 * Merge one session's marks into the project's notes file, so the HUD notes a human left reach the
 * platform with the rest of `.reticle/` instead of dying with the session that held them.
 *
 * Never throws: a note that cannot be written must not break the event that carried it.
 */
export function recordNotes(
  reticleRoot: string | undefined,
  marks: readonly ReviewMark[],
  scope: 'project' | 'unassigned' = 'project',
): boolean {
  if (reticleRoot === undefined || 0 === marks.length) {
    return false;
  }
  const path = join(reticleRoot, ReticleDir.NOTES_FILE);
  try {
    const held = read(path)?.notes;
    if (held === undefined) {
      return false;
    }
    for (const { id: _id, at: _at, ...note } of marks) {
      const key = 'unassigned' === scope ? unassignedNoteKey(note) : noteKey(note);
      // Pinning a note again makes it new. Resolving it keeps its place in review history.
      if (note.status === MarkStatus.PENDING) {
        delete held[key];
      }
      held[key] = note;
    }
    const keys = Object.keys(held);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_NOTES))) {
      delete held[stale];
    }
    mkdirSync(reticleRoot, { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ notes: held } satisfies NotesFile, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
    try {
      renameSync(tmp, path);
    } catch {
      unlinkSync(tmp);
      return false;
    }
    return true;
  } catch {
    // Keep the change in memory if the checkout is read-only or the disk is full.
    return false;
  }
}
