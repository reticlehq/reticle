import { afterEach, describe, expect, it } from 'vitest';
import { SnapshotMode } from '@reticlehq/core';
import { buildSnapshot } from './snapshot.js';

/**
 * A file input maps to the `button` role, so without a marker on its snapshot line an agent cannot
 * tell an upload target apart from an ordinary button before calling `upload`.
 */
describe('file input marker in snapshots', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('marks an unlabelled file input as Choose File with [type=file] in interactive mode', () => {
    document.body.innerHTML = '<form><input type="file" /><button>Upload</button></form>';
    const tree = buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree;
    expect(tree).toMatch(/- button "Choose File" \(ref=e\d+\) \[type=file\]/);
    expect(tree).toMatch(/- button "Upload" \(ref=e\d+\)$/m);
  });

  it('marks an unlabelled file input with [type=file] in full mode', () => {
    document.body.innerHTML = '<input type="file" />';
    const tree = buildSnapshot({ mode: SnapshotMode.FULL }).tree;
    expect(tree).toMatch(/- button "Choose File" \(ref=e\d+\) \[type=file\]/);
  });

  it('keeps [type=file] on a labelled file input too', () => {
    document.body.innerHTML = '<label for="f">Attach a file</label><input id="f" type="file" />';
    const tree = buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree;
    expect(tree).toMatch(/- button "Attach a file" \(ref=e\d+\) \[type=file\]/);
  });

  it('places [type=file] before state suffixes and test ids', () => {
    document.body.innerHTML = '<input type="file" disabled data-testid="avatar-upload" />';
    const tree = buildSnapshot({ mode: SnapshotMode.INTERACTIVE, ids: true }).tree;
    expect(tree).toMatch(
      /- button "Choose File" \(ref=e\d+\) \[type=file\] \[disabled\] \[testid=avatar-upload\]/,
    );
  });

  it('does not add [type=file] to ordinary buttons', () => {
    document.body.innerHTML =
      '<button>Save</button><input type="button" value="Browse" /><input type="submit" value="Send" />';
    const tree = buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree;
    expect(tree).not.toContain('[type=file]');
  });
});
