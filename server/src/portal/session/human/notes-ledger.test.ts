import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { MarkAnchorStrategy, MarkStatus, ReticleDir } from '@reticlehq/core';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';
import { noteKey, openProjectReviews, recordNotes, type NotesFile } from './notes-ledger.js';
import { ReviewStore } from './review-store.js';

const data = (note: string) => ({
  note,
  anchor: 'component:Submit@src/Checkout.tsx:42',
  strategy: MarkAnchorStrategy.COMPONENT,
  route: '/checkout',
});

const readNotes = (root: string): NotesFile =>
  JSON.parse(readFileSync(join(root, ReticleDir.NOTES_FILE), 'utf8')) as NotesFile;

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'reticle-notes-'));
  onTestFinished(() => removeTempDirSync(root));
  return root;
}

describe('the notes ledger', () => {
  it('restores the same id and resolution from disk with no shared session state', () => {
    const root = tempRoot();
    const original = openProjectReviews(root).add(data('total is wrong'), 42);
    const restarted = openProjectReviews(root);
    expect(restarted.pending()).toEqual([{ ...original, at: 0 }]);
    expect(restarted.resolve(original.id)).toBe(true);
    const later = openProjectReviews(root);
    expect(later.pending()).toEqual([]);
    expect(later.all()).toMatchObject([{ id: original.id, status: MarkStatus.RESOLVED }]);
    expect(later.resolve(original.id)).toBe(false);
    later.add(data('total is wrong'), 9);
    expect(later.all()).toHaveLength(1);
    expect(openProjectReviews(root).pendingCount()).toBe(1);
  });

  it('leaves an unreadable ledger intact and keeps new marks in memory', () => {
    const root = tempRoot();
    const path = join(root, ReticleDir.NOTES_FILE);
    const truncated = '{"notes":{';
    writeFileSync(path, truncated);
    const store = openProjectReviews(root);
    store.add(data('new'), 1);
    expect(store.pendingCount()).toBe(1);
    expect(readFileSync(path, 'utf8')).toBe(truncated);
  });

  it('retries a resolution after a temporary write failure', () => {
    const root = tempRoot();
    const store = openProjectReviews(root);
    const mark = store.add(data('broken'), 1);
    const path = join(root, ReticleDir.NOTES_FILE);
    const backup = join(root, 'backup');
    renameSync(path, backup);
    mkdirSync(path);
    expect(store.resolve(mark.id)).toBe(true);
    rmdirSync(path);
    renameSync(backup, path);
    store.add(data('another problem'), 2);
    expect(
      openProjectReviews(root)
        .pending()
        .map((m) => m.note),
    ).toEqual(['another problem']);
  });

  it('distinguishes a newline in the anchor from a newline in the text', () => {
    const root = tempRoot();
    const store = openProjectReviews(root);
    const first = store.add({ ...data('z'), anchor: 'x\ny' }, 1);
    const second = store.add({ ...data('y\nz'), anchor: 'x' }, 2);
    expect(first.id).not.toBe(second.id);
    expect(openProjectReviews(root).pendingCount()).toBe(2);
  });

  it('keeps a note on disk through its resolution, and across a new session', () => {
    const root = tempRoot();
    const first = new ReviewStore((marks) => recordNotes(root, marks));
    const mark = first.add(data('total is wrong'), 10);
    first.add(data('button misaligned'), 20);
    first.resolve(mark.id);

    // Writes from a later session must keep the earlier notes.
    const second = new ReviewStore((marks) => recordNotes(root, marks));
    second.add(data('footer overlaps'), 5);

    const { notes } = readNotes(root);
    expect(Object.keys(notes)).toHaveLength(3);
    expect(notes[noteKey(data('total is wrong'))]?.status).toBe(MarkStatus.RESOLVED);
    expect(notes[noteKey(data('footer overlaps'))]).toMatchObject({
      note: 'footer overlaps',
      status: MarkStatus.PENDING,
    });
    expect(JSON.stringify(notes)).not.toContain('"id"');
  });

  it('writes nothing when no project is known', () => {
    const mark = new ReviewStore().add(data('lost'), 1);
    const cwdBefore = readdirSync(process.cwd());
    recordNotes(undefined, [mark]);
    expect(readdirSync(process.cwd())).toEqual(cwdBefore);
  });

  it('keeps the newest five hundred, dropping the oldest', () => {
    const root = tempRoot();
    const store = new ReviewStore((marks) => recordNotes(root, marks));
    for (let i = 0; i < 502; i++) {
      store.add(data(`note ${String(i)}`), i);
    }
    const { notes } = readNotes(root);
    expect(Object.keys(notes)).toHaveLength(500);
    expect(notes[noteKey(data('note 0'))]).toBeUndefined();
    expect(notes[noteKey(data('note 501'))]?.note).toBe('note 501');
  });
});
