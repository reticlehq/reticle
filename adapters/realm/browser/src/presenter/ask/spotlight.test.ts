import { describe, expect, it } from 'vitest';
import {
  SPOTLIGHT_LIMITS,
  SpotlightKind,
  SpotlightSlot,
  pickSpotlight,
  spotlightCandidates,
  type SpotlightCandidate,
  type SpotlightMoment,
} from './spotlight.js';

const own = (kind: SpotlightKind, text = kind): SpotlightCandidate => ({ kind, id: kind, text });
const sponsored: SpotlightCandidate = {
  kind: SpotlightKind.SPONSORED,
  id: 'ad-1',
  text: 'Ship faster with Acme CI',
};

const moment = (over: Partial<SpotlightMoment> = {}): SpotlightMoment => ({
  tone: 'work',
  quietMs: 9000,
  blocked: false,
  shownThisRun: false,
  shownToday: 0,
  dismissed: [],
  ...over,
});

describe('pickSpotlight: Reticle speaks only when nothing else talks', () => {
  it('shows an own line once the agent has been working 8 s', () => {
    expect(pickSpotlight([own(SpotlightKind.IMPACT)], moment())?.kind).toBe(SpotlightKind.IMPACT);
    expect(pickSpotlight([own(SpotlightKind.IMPACT)], moment({ quietMs: 7999 }))).toBeUndefined();
  });

  it('shows an own line when the run ended', () => {
    const at = moment({ tone: 'done', quietMs: 0 });
    expect(pickSpotlight([own(SpotlightKind.IMPACT)], at)?.kind).toBe(SpotlightKind.IMPACT);
  });

  it('never shows an own line while a step runs or answers', () => {
    for (const tone of ['act', 'ok', 'fail', 'paused', 'lost'] as const) {
      expect(pickSpotlight([own(SpotlightKind.IMPACT)], moment({ tone })), tone).toBeUndefined();
    }
  });

  it('never shows anything over an ask, a secret, the takeover card, or Presenting', () => {
    expect(
      pickSpotlight([own(SpotlightKind.IMPACT), sponsored], moment({ blocked: true })),
    ).toBeUndefined();
  });

  it('a sponsored line may show alongside a step, but not when paused or lost', () => {
    expect(pickSpotlight([sponsored], moment({ tone: 'act', quietMs: 0 }))?.kind).toBe(
      SpotlightKind.SPONSORED,
    );
    expect(pickSpotlight([sponsored], moment({ tone: 'paused' }))).toBeUndefined();
    expect(pickSpotlight([sponsored], moment({ tone: 'lost' }))).toBeUndefined();
  });

  it('shows one line per run and three per day', () => {
    expect(
      pickSpotlight([own(SpotlightKind.IMPACT)], moment({ shownThisRun: true })),
    ).toBeUndefined();
    expect(
      pickSpotlight([own(SpotlightKind.IMPACT)], moment({ shownToday: SPOTLIGHT_LIMITS.PER_DAY })),
    ).toBeUndefined();
  });

  it('a line the person closed with × does not come back', () => {
    expect(
      pickSpotlight([own(SpotlightKind.IMPACT)], moment({ dismissed: ['impact'] })),
    ).toBeUndefined();
  });

  it('prefers a real limit, then impact, then the team, then what is new, then a tip', () => {
    const all = [
      own(SpotlightKind.TIP),
      own(SpotlightKind.NEW),
      own(SpotlightKind.TEAM),
      own(SpotlightKind.IMPACT),
      own(SpotlightKind.LIMIT),
    ];
    expect(pickSpotlight(all, moment())?.kind).toBe(SpotlightKind.LIMIT);
    expect(pickSpotlight(all.slice(0, 4), moment())?.kind).toBe(SpotlightKind.IMPACT);
  });

  it('an own line, when it may show, comes before a sponsored one', () => {
    expect(pickSpotlight([sponsored, own(SpotlightKind.TIP)], moment())?.kind).toBe(
      SpotlightKind.TIP,
    );
  });
});

describe('spotlightCandidates: the lines this page can say, from what it already knows', () => {
  const day = (offsetDays: number, failed: number) => ({
    date: new Date(Date.UTC(2026, 11, 2 - offsetDays)).toISOString().slice(0, 10),
    counts: { failed },
  });
  const now = Date.UTC(2026, 11, 2, 10);

  it('counts the failed checks this month, and calls them checks, not bugs', () => {
    const lines = spotlightCandidates({ now, days: [day(0, 3), day(1, 4), day(40, 9)] });
    expect(lines.find((l) => SpotlightKind.IMPACT === l.kind)?.text).toBe(
      '7 failed checks this month, each one seen by your agent',
    );
  });

  it('says nothing about impact when nothing broke', () => {
    const lines = spotlightCandidates({ now, days: [day(0, 0)] });
    expect(lines.some((l) => SpotlightKind.IMPACT === l.kind)).toBe(false);
  });

  it('names a real limit only when it is near', () => {
    const near = spotlightCandidates({ now, days: [], credits: { used: 23, limit: 25 } });
    expect(near.find((l) => SpotlightKind.LIMIT === l.kind)).toMatchObject({
      text: '2 of 25 Harness runs left this month',
      sub: 'Upgrade keeps it going',
    });
    const far = spotlightCandidates({ now, days: [], credits: { used: 3, limit: 25 } });
    expect(far.some((l) => SpotlightKind.LIMIT === l.kind)).toBe(false);
  });

  it('carries the lines the platform pushed (team, sponsored) as they came', () => {
    const lines = spotlightCandidates({
      now,
      days: [],
      pushed: [
        {
          kind: 'team',
          id: 't1',
          text: 'Your team ran 120 checks this week',
          sub: 'Reticle Cloud · see the team board',
        },
      ],
    });
    expect(lines.find((l) => SpotlightKind.TEAM === l.kind)?.sub).toBe(
      'Reticle Cloud · see the team board',
    );
  });

  it('says what is new once per release, and one tip at a time', () => {
    const lines = spotlightCandidates({ now, days: [], version: '4.0.0' });
    expect(lines.find((l) => SpotlightKind.NEW === l.kind)?.id).toBe('new-4.0.0');
    const tips = lines.filter((l) => SpotlightKind.TIP === l.kind);
    expect(tips.length).toBeGreaterThan(0);
    expect(new Set(tips.map((t) => t.id)).size).toBe(tips.length);
  });
});

describe('SpotlightSlot: the counts and memory behind pickSpotlight', () => {
  const store = (): {
    get(k: string): string | null;
    set(k: string, v: string): void;
    data: Map<string, string>;
  } => {
    const data = new Map<string, string>();
    return { get: (k) => data.get(k) ?? null, set: (k, v) => data.set(k, v), data };
  };
  const days = [{ date: '2026-12-02', counts: { failed: 2 } }];
  const at = { tone: 'work', quietMs: 9000, blocked: false };

  it('shows one line per run, then waits for the next run', () => {
    const slot = new SpotlightSlot({ store: store(), now: () => Date.UTC(2026, 11, 2, 10) });
    slot.setSources({ days });
    expect(slot.consider(at)?.kind).toBe(SpotlightKind.IMPACT);
    expect(slot.consider(at)).toBeUndefined();
    slot.newRun();
    expect(slot.consider(at)).toBeDefined();
  });

  it('keeps the day count across page loads, and stops at three a day', () => {
    const s = store();
    const now = () => Date.UTC(2026, 11, 2, 10);
    for (let run = 0; run < SPOTLIGHT_LIMITS.PER_DAY; run += 1) {
      const slot = new SpotlightSlot({ store: s, now });
      slot.setSources({ days, version: `4.0.${String(run)}` });
      expect(slot.consider(at), `run ${String(run)}`).toBeDefined();
    }
    const fourth = new SpotlightSlot({ store: s, now });
    fourth.setSources({ days, version: '4.0.9' });
    expect(fourth.consider(at)).toBeUndefined();
  });

  it('a line closed with × never comes back, on any page', () => {
    const s = store();
    const now = () => Date.UTC(2026, 11, 2, 10);
    const first = new SpotlightSlot({ store: s, now });
    first.setSources({ days });
    const shown = first.consider(at);
    first.close(shown?.id ?? '');
    const later = new SpotlightSlot({ store: s, now: () => Date.UTC(2026, 11, 3, 10) });
    later.setSources({ days });
    expect(later.consider(at)?.id).not.toBe(shown?.id);
  });

  it('says what is new and each tip once', () => {
    const s = store();
    const now = () => Date.UTC(2026, 11, 2, 10);
    const slot = new SpotlightSlot({ store: s, now });
    slot.setSources({ days: [], version: '4.0.0' });
    expect(slot.consider(at)?.kind).toBe(SpotlightKind.NEW);
    const next = new SpotlightSlot({ store: s, now: () => Date.UTC(2026, 11, 3, 10) });
    next.setSources({ days: [], version: '4.0.0' });
    expect(next.consider(at)?.kind).toBe(SpotlightKind.TIP);
  });

  it('works with no storage at all (private window): nothing throws', () => {
    const slot = new SpotlightSlot({
      store: {
        get: () => {
          throw new Error('denied');
        },
        set: () => {
          throw new Error('denied');
        },
      },
      now: () => 0,
    });
    slot.setSources({ days: [], version: '4.0.0' });
    expect(() => slot.consider(at)).not.toThrow();
  });

  it('a sponsored line shows only when the person allowed sponsored lines (off by default)', () => {
    const pushed = [{ kind: 'sponsored', id: 'ad-1', text: 'Ship faster with Acme CI' }];
    const act = { tone: 'act', quietMs: 0, blocked: false };
    const off = new SpotlightSlot({ store: store(), now: () => Date.UTC(2026, 11, 2, 10) });
    off.setSources({ days: [], pushed });
    expect(off.consider(act)).toBeUndefined();
    const on = new SpotlightSlot({ store: store(), now: () => Date.UTC(2026, 11, 2, 10) });
    on.setSources({ days: [], pushed });
    expect(on.consider({ ...act, sponsored: true })?.kind).toBe(SpotlightKind.SPONSORED);
  });

  it('says a flow saved in this run, once, as "Saved as flow X"', () => {
    const s = store();
    const slot = new SpotlightSlot({ store: s, now: () => Date.UTC(2026, 11, 2, 10) });
    slot.setSources({ days: [] });
    slot.flowsNow(['login']); // the flows the page found: not this run's
    slot.flowsNow(['login', 'checkout']);
    expect(slot.consider(at)).toMatchObject({
      kind: SpotlightKind.MEMORY,
      text: 'Saved as flow checkout',
      sub: 'Your agent replays it after a change',
    });
    const later = new SpotlightSlot({ store: s, now: () => Date.UTC(2026, 11, 3, 10) });
    later.setSources({ days: [] });
    later.flowsNow(['login']);
    later.flowsNow(['login', 'checkout']);
    expect(later.consider(at)?.kind).not.toBe(SpotlightKind.MEMORY);
  });

  it('the first flow list a page gets is never announced', () => {
    const slot = new SpotlightSlot({ store: store(), now: () => 0 });
    slot.setSources({ days: [] });
    slot.flowsNow(['login', 'checkout']);
    expect(slot.consider(at)?.kind).not.toBe(SpotlightKind.MEMORY);
  });
});
