import { describe, expect, it } from 'vitest';
import {
  emptyImpactCounts,
  emptyImpactRecords,
  estimateImpactSavings,
  type ImpactDefect,
  type ImpactScope,
  type ImpactSnapshot,
} from '@reticlehq/core';
import { flowsFrom, impactViewFrom } from './hud-data.js';

function scope(days: number, defects: ImpactDefect[]): ImpactScope {
  const counts = { ...emptyImpactCounts(), verdicts: 44, passed: 40, failed: 3, unknown: 1 };
  return {
    counts,
    days: Array.from({ length: days }, (_, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      counts: { ...emptyImpactCounts(), passed: i, failed: 0 === i % 3 ? 1 : 0 },
    })),
    records: emptyImpactRecords(),
    savings: estimateImpactSavings(counts),
    since: 0,
    defects,
  };
}

const defects: ImpactDefect[] = [
  { at: 3, title: 'Receipt has no VAT line', source: 'src/receipt.tsx:48' },
  { at: 2, title: 'Invite email not sent' },
  { at: 1, title: 'Export drops the date' },
  { at: 0, title: 'An old one' },
];

const snapshot = (over: Partial<ImpactSnapshot> = {}): ImpactSnapshot => ({
  schemaVersion: 1,
  project: scope(20, defects),
  global: scope(1, []),
  ...over,
});

describe('what the panel shows beyond the run', () => {
  it('reads the project from the IMPACT push: counts, two weeks, the defects with their source', () => {
    const view = impactViewFrom(snapshot({ projectName: 'shop' }));
    expect(view).toMatchObject({ projectName: 'shop', passed: 40, failed: 3, unknown: 1 });
    expect(view?.days).toHaveLength(14);
    expect(view?.days.at(-1)).toEqual({ date: '2026-11-20', passed: 19, failed: 0 });
    expect(view?.defects).toEqual([
      { title: 'Receipt has no VAT line', source: 'src/receipt.tsx:48' },
      { title: 'Invite email not sent' },
      { title: 'Export drops the date' },
    ]);
  });

  it('says who is signed in, and what the Harness may do', () => {
    const view = impactViewFrom(
      snapshot({
        account: { signedIn: true, email: 'dev@example.com' },
        harnessConfig: { provider: 'x', harnessEnabled: false, harnessEntitled: true },
      }),
    );
    expect(view?.account).toEqual({ signedIn: true, who: 'dev@example.com' });
    expect(view?.harness).toEqual({ enabled: false, entitled: true });
  });

  it('is nothing for something that is not a snapshot', () => {
    expect(impactViewFrom({ project: 'x' })).toBeUndefined();
    expect(impactViewFrom(undefined)).toBeUndefined();
  });

  it('takes saved flows by name, as the page did', () => {
    expect(flowsFrom(['checkout-eu', { name: 'signup' }, { nope: 1 }, '', 7])).toEqual([
      { name: 'checkout-eu' },
      { name: 'signup' },
    ]);
    expect(flowsFrom('x')).toEqual([]);
  });
});
