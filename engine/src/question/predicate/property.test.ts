import { describe, expect, it } from 'vitest';
import { numberOf, satisfiesProperty } from './property.js';

/**
 * Asserting a PROPERTY of a value rather than its exact bytes.
 *
 * Every predicate this engine had compared for equality, which cannot express the one thing a
 * generative feature needs: an app whose output IS a model's output is different on every run and
 * correct on every one of them. "The summary equals 'Paris is the capital'" fails the next run for
 * the right answer; "the summary is a non-empty string that mentions Paris" holds.
 *
 * The discipline that has to survive is DETERMINISM. A schema check, a tolerance, a membership
 * test and a pattern match are all decidable by this function alone, with no model in the loop and
 * no network call. "Ask a model whether it looks right" is not, and it would make the verdict
 * unfalsifiable — which is the exact failure `no-fault` exists to name rather than paper over.
 */
describe('satisfiesProperty', () => {
  describe('nonEmpty — the model produced SOMETHING', () => {
    it('holds for a non-empty string, array or object', () => {
      expect(satisfiesProperty('a summary', { property: 'nonEmpty' }).ok).toBe(true);
      expect(satisfiesProperty([1], { property: 'nonEmpty' }).ok).toBe(true);
      expect(satisfiesProperty({ a: 1 }, { property: 'nonEmpty' }).ok).toBe(true);
    });
    it('fails for empty, whitespace, null and undefined — the real failure modes', () => {
      for (const v of ['', '   ', [], {}, null, undefined]) {
        expect(satisfiesProperty(v, { property: 'nonEmpty' }).ok, JSON.stringify(v)).toBe(false);
      }
    });
  });

  describe('oneOf — a classification landed in the allowed set', () => {
    it('holds for a member and fails for anything else', () => {
      const p = { property: 'oneOf', values: ['positive', 'neutral', 'negative'] } as const;
      expect(satisfiesProperty('neutral', p).ok).toBe(true);
      expect(satisfiesProperty('NEUTRAL', p).ok).toBe(false);
      expect(satisfiesProperty('confused', p).ok).toBe(false);
    });
  });

  describe('withinTolerance — a number near enough', () => {
    const p = { property: 'withinTolerance', of: 100, tolerance: 5 } as const;
    it('holds on and inside the bound, fails outside it', () => {
      expect(satisfiesProperty(100, p).ok).toBe(true);
      expect(satisfiesProperty(105, p).ok).toBe(true);
      expect(satisfiesProperty(95, p).ok).toBe(true);
      expect(satisfiesProperty(105.01, p).ok).toBe(false);
    });
    it('fails a non-number rather than coercing it — "100" is not 100', () => {
      expect(satisfiesProperty('100', p).ok).toBe(false);
      expect(satisfiesProperty(Number.NaN, p).ok).toBe(false);
    });
  });

  describe('matchesPattern — the shape of the output', () => {
    it('holds when the pattern matches the string form', () => {
      expect(
        satisfiesProperty('order-4821', { property: 'matchesPattern', pattern: '^order-\\d+$' }).ok,
      ).toBe(true);
      expect(
        satisfiesProperty('order-x', { property: 'matchesPattern', pattern: '^order-\\d+$' }).ok,
      ).toBe(false);
    });
    it('REFUSES an invalid pattern instead of passing or throwing', () => {
      // A pattern that cannot compile must not read as "no match" — that is a broken check reported
      // as a real negative, which is the false-green shape in miniature.
      const r = satisfiesProperty('x', { property: 'matchesPattern', pattern: '([' });
      expect(r.ok).toBe(false);
      expect(r.because).toMatch(/not a valid/i);
    });
  });

  describe('type — the output is the right KIND of thing', () => {
    it('distinguishes array from object, which typeof cannot', () => {
      expect(satisfiesProperty([1, 2], { property: 'type', is: 'array' }).ok).toBe(true);
      expect(satisfiesProperty({ a: 1 }, { property: 'type', is: 'array' }).ok).toBe(false);
      expect(satisfiesProperty({ a: 1 }, { property: 'type', is: 'object' }).ok).toBe(true);
      expect(satisfiesProperty([1], { property: 'type', is: 'object' }).ok).toBe(false);
    });
    it('does not count null as an object', () => {
      expect(satisfiesProperty(null, { property: 'type', is: 'object' }).ok).toBe(false);
    });
  });

  it('always says WHY, so a failure is actionable without a second call', () => {
    const r = satisfiesProperty('', { property: 'nonEmpty' });
    expect(r.ok).toBe(false);
    expect(r.because.length).toBeGreaterThan(10);
  });
});

/**
 * `numberOf` is the one reader behind `compare` as "number", `increased` and `decreased`.
 *
 * Two shapes were misread. A shortened number lost its scale: "1.2K" read as 1.2, so "$950K" to
 * "$1.2M" passed a "decreased" check. A leading decimal point was dropped: "$.99" read as 99.
 */
describe('numberOf', () => {
  const read = (value: unknown): number | string => {
    const r = numberOf({ value });
    return 'n' in r ? r.n : r.why;
  };

  describe('refuses a shortened number, because its exact value is unknown', () => {
    it.each([
      '1.2K',
      '1.2k',
      '$1.2M',
      '3B',
      '1T',
      '2.5bn',
      '999K views',
      '-$4.5M',
      '(1.2K)',
      '34 million',
      '34million',
      '5 Thousand',
      '1.5 BILLION',
      '2 trillion',
      '5 K',
      '$1.2 K',
      '$5 M',
      '£1.2m',
      'US$1.2m',
      '-£1.2m',
      '$3b',
      '€5 t',
      '3 bn',
      '1.2 Bn',
      '1.2 Mio',
      '1.2 Mio. €',
      '₹1.2L',
      '₹3Cr',
      '₹1.2LCr',
      '₹11KCr',
      '3 lakh',
    ])('refuses %j', (text) => {
      const r = numberOf({ value: text });
      expect('why' in r).toBe(true);
      const why = 'why' in r ? r.why : '';
      expect(why).toContain(JSON.stringify(text));
      expect(why).toContain('shortened');
      expect(why).toContain('exact value is unknown');
      expect(why).toContain('Assert');
    });

    it('refuses every compact number that Intl.NumberFormat writes for en-US', () => {
      const compact = new Intl.NumberFormat('en-US', { notation: 'compact' });
      const compactMoney = new Intl.NumberFormat('en-US', {
        notation: 'compact',
        style: 'currency',
        currency: 'USD',
      });
      for (const n of [1_200, 34_000, 950_000, 1_200_000, 3_400_000_000, 2_000_000_000_000]) {
        expect(read(compact.format(n))).toEqual(expect.stringContaining('shortened'));
        expect(read(compactMoney.format(n))).toEqual(expect.stringContaining('shortened'));
      }
    });

    it.each([
      ['en-GB', 'GBP'],
      ['en-GB', 'USD'],
      ['en-IN', 'INR'],
    ])(
      'refuses every compact amount that Intl.NumberFormat writes for %s in %s',
      (locale, currency) => {
        const money = new Intl.NumberFormat(locale, {
          notation: 'compact',
          style: 'currency',
          currency,
        });
        for (const n of [1_200, 34_000, 950_000, 1_200_000, 34_000_000, 3_400_000_000, 2e12]) {
          expect(read(money.format(n))).toEqual(expect.stringContaining('shortened'));
          expect(read(money.format(-n))).toEqual(expect.stringContaining('shortened'));
        }
      },
    );
  });

  describe('still reads a unit or a word after a number', () => {
    it.each([
      ['5 MB', 5],
      ['5kg', 5],
      ['5m', 5],
      ['5 min', 5],
      ['3rd', 3],
      ['50%', 50],
      ['12 Monday', 12],
      ['5 Boxes', 5],
      ['5Kb', 5],
      ['5 m', 5],
      ['1.2L', 1.2],
      ['$5 min', 5],
      ['$5 Meal', 5],
      ['$20 credit', 20],
      ['10 thousandths', 10],
      ['1 Billionaire', 1],
    ])('reads %j as %d', (text, n) => {
      expect(read(text)).toBe(n);
    });
  });

  describe('reads a leading decimal point', () => {
    it.each([
      ['.99', 0.99],
      ['$.99', 0.99],
      ['-.5', -0.5],
      ['-$.99', -0.99],
      ['Total: .5', 0.5],
      ['Total:.5', 0.5],
      ['x=.5', 0.5],
      ['(.5)', 0.5],
      ['+.5', 0.5],
      ['Fig.5', 5],
      ['Loading...5', 5],
    ])('reads %j as %d', (text, n) => {
      expect(read(text)).toBe(n);
    });

    it('still refuses "1.2.3"', () => {
      expect(read('1.2.3')).toEqual(expect.stringContaining('2 numbers'));
    });
  });

  it('reads every plain and currency number that Intl.NumberFormat writes for en-US', () => {
    const plain = new Intl.NumberFormat('en-US');
    const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    const values = [
      0, 0.5, 0.99, 7, 12.34, 999, 1_000, 1_234.5, 950_000, 1_200_000, -0.99, -1_187.01,
    ];
    for (const n of values) {
      expect(read(plain.format(n))).toBe(Number(plain.format(n).replace(/,/g, '')));
      expect(read(money.format(n))).toBe(Number(money.format(n).replace(/[$,]/g, '')));
    }
  });
});
