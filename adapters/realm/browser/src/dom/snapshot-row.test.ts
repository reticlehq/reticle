/*
 * Seen through Reticle Desktop on TodoMVC: "mark pay bills as completed". Every row's checkbox is
 * named "Toggle Todo", and the interactive snapshot printed three identical lines, so the driver
 * ticked a row by luck. A control in a row says which row it is in.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { SnapshotMode } from '@reticlehq/core';
import { buildSnapshot } from './snapshot.js';

const tree = (): string => buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree;

describe('a control in a row', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('names the row it is in, so rows with the same control can be told apart', () => {
    document.body.innerHTML =
      '<ul>' +
      ['buy milk', 'pay bills', 'call mom']
        .map(
          (t) =>
            `<li><input type="checkbox" aria-label="Toggle Todo"><label>${t}</label><button aria-label="Delete"></button></li>`,
        )
        .join('') +
      '</ul>';
    const lines = tree()
      .split('\n')
      .filter((l) => l.includes('Toggle Todo'));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('[row="pay bills"]');
    expect(tree()).toContain('button "Delete"');
    expect(
      tree()
        .split('\n')
        .find((l) => l.includes('Delete')),
    ).toContain('[row="buy milk"]');
  });

  it('adds nothing when the row says no more than the control', () => {
    document.body.innerHTML =
      '<nav><ul><li><a href="/a">Home</a></li><li><a href="/b">Runs</a></li></ul></nav>';
    expect(tree()).not.toContain('[row=');
  });

  it('cuts a long row to a short label', () => {
    document.body.innerHTML = `<table><tr><td>${'x'.repeat(200)}</td><td><button>Edit</button></td></tr></table>`;
    const line =
      tree()
        .split('\n')
        .find((l) => l.includes('Edit')) ?? '';
    expect(/\[row="([^"]*)"\]/.exec(line)?.[1]?.length ?? 0).toBeLessThanOrEqual(41);
  });
});
