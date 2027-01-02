/**
 * A native `<select>` is one control, whatever the number of its options.
 *
 * Its closed list still puts one `option` line per choice in the snapshot, and each was a step. A
 * script click on such an option does not select it, so the crawl spent its budget on the choices of
 * one field and reported each one as a dead control (#1131).
 */

import { describe, expect, it } from 'vitest';
import {
  type CommandResult,
  EventType,
  NATIVE_SELECT_MARK,
  type ReticleEvent,
  ReticleCommand,
} from '@reticlehq/core';
import { SELECT_OPTIONS_NOT_TRIED } from '@/features/exhaust/session-fold.js';
import { crawl } from './crawl.js';

const COUNTRY = `- combobox "Country" ${NATIVE_SELECT_MARK}`;

const noSleep = (): Promise<void> => Promise.resolve();

/** A page where only the clicks on `working` do something. */
function makeSession(
  tree: string,
  clicks: string[],
  working: readonly string[],
): Parameters<typeof crawl>[0] {
  let clock = 0;
  const events: ReticleEvent[] = [];
  const ok = (result: unknown): Promise<CommandResult> =>
    Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result });
  return {
    elapsed: () => clock,
    eventsSince: (since) => events.filter((e) => e.t > since),
    command: (name, args) => {
      if (name === ReticleCommand.SNAPSHOT) {
        return ok({ tree });
      }
      const ref = String(args?.['ref']);
      clicks.push(ref);
      clock += 1;
      if (working.includes(ref)) {
        events.push({ type: EventType.DOM_ADDED, t: clock, sessionId: 's', data: {} });
      }
      return ok({ ok: true, dispatched: true });
    },
  };
}

const TEN_OPTIONS = Array.from(
  { length: 10 },
  (_, i) => `  - option "Country ${String(i)}" (ref=e${String(i + 10)})`,
);

describe('crawl and a native select', () => {
  it('spends one step on a select with ten options, and reaches the control after it', async () => {
    const clicks: string[] = [];
    const tree = [
      `- combobox "Country" (ref=e1) ${NATIVE_SELECT_MARK}`,
      ...TEN_OPTIONS,
      '- button "Save" (ref=e2)',
    ].join('\n');
    const report = await crawl(makeSession(tree, clicks, ['e2']), { maxSteps: 2 }, noSleep);
    expect(report.visited).toEqual([COUNTRY, '- button "Save"']);
    expect(report.interactiveFound).toBe(2);
    expect(report.counts.deadControls).toBe(0);
    // What the choices lead to was not explored, and the report says so.
    expect(report.notJudged).toEqual([
      { ref: 'e1', desc: COUNTRY, reason: SELECT_OPTIONS_NOT_TRIED },
    ]);
    // The options are not controls the crawl missed, before or after its clicks.
    expect(report.truncated).toBe(false);
    expect(report.coverageNote).toBeUndefined();
  });

  it('still clicks the options of a custom combobox that are directly under it', async () => {
    const clicks: string[] = [];
    const tree = [
      '- combobox "Fruit" (ref=e1)',
      '  - option "Apple" (ref=e2)',
      '  - option "Pear" (ref=e3)',
    ].join('\n');
    const report = await crawl(makeSession(tree, clicks, ['e1', 'e2', 'e3']), {}, noSleep);
    expect(clicks).toEqual(['e1', 'e2', 'e3']);
    expect(report.notJudged).toBeUndefined();
  });

  it('still clicks the options of an open custom listbox', async () => {
    const clicks: string[] = [];
    const tree = [
      '- combobox "Fruit" (ref=e1)',
      '- listbox "Fruit" (ref=e2)',
      '  - option "Apple" (ref=e3)',
      '- option "Pear" (ref=e4)',
    ].join('\n');
    await crawl(makeSession(tree, clicks, ['e1', 'e2', 'e3', 'e4']), {}, noSleep);
    expect(clicks).toEqual(['e1', 'e2', 'e3', 'e4']);
  });

  it('still clicks the options of a listbox inside a combobox wrapper', async () => {
    const clicks: string[] = [];
    const tree = [
      '- combobox "Fruit" (ref=e1)',
      '  - textbox "Fruit" (ref=e2)',
      '  - listbox (ref=e3) [value="Fruit"]',
      '    - option "Apple" (ref=e4)',
    ].join('\n');
    await crawl(makeSession(tree, clicks, ['e1', 'e2', 'e3', 'e4']), {}, noSleep);
    expect(clicks).toContain('e4');
  });
});
