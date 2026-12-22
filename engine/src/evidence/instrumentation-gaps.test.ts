import { describe, expect, it } from 'vitest';
import { InstrumentationGapKind } from '@reticlehq/core/artifacts';
import { gapsForAction, type ActionInstrumentationFacts } from './instrumentation-gaps.js';

const clean: ActionInstrumentationFacts = {
  pass: true,
  source: 'src/Pay.tsx:42',
  stateAsked: false,
  stateUnwatched: false,
  domMutated: false,
  signalsFired: 1,
};

const kinds = (facts: Partial<ActionInstrumentationFacts>): string[] =>
  gapsForAction({ ...clean, ...facts }).map((g) => g.kind);

describe('gapsForAction', () => {
  it('reports nothing when the app told Reticle everything it needed', () => {
    expect(gapsForAction(clean)).toEqual([]);
  });

  /**
   * The gate itself lives in `isChangeUndeclared`, which is the only thing that may decide whether a
   * change went undeclared. Here the fact arrives already decided, and the only question is whether
   * the gap is emitted — and what it is allowed to say.
   */
  describe('a verdict drawn over a change nothing declared', () => {
    it('reports it when the caller says the change went undeclared', () => {
      expect(kinds({ changeUndeclared: true })).toEqual([InstrumentationGapKind.UNDECLARED_CHANGE]);
    });

    it('says nothing when it did not', () => {
      expect(kinds({ changeUndeclared: false })).toEqual([]);
    });

    /**
     * NEVER invent the intent. A guessed statement reads as the developer's own words and an agent
     * will act on it, which is strictly worse than honest absence — so the gap may not carry the
     * file, the line, or the ref it happened to be driving. The remedy asks; it does not answer.
     */
    it('names no file, line or ref, because nothing here knows what the change was for', () => {
      const [gap] = gapsForAction({
        ...clean,
        pass: false,
        source: 'src/Pay.tsx:42',
        ref: 'e12',
        changeUndeclared: true,
      }).filter((g) => InstrumentationGapKind.UNDECLARED_CHANGE === g.kind);
      expect(gap?.source).toBeUndefined();
      expect(gap?.ref).toBeUndefined();
      expect(gap?.fix).toContain('reticle_intent');
    });
  });

  /**
   * THE rule, and the one most likely to erode. A gap is a finding only when the verdict came back
   * weaker BECAUSE of it. A gap nobody hit is a backlog, and a backlog reported as a finding is how
   * an agent learns to stop reading findings.
   */
  describe('only fires when the absence changed the answer', () => {
    it('says nothing about a missing source mapping on a verdict that passed', () => {
      expect(kinds({ pass: true, source: undefined })).toEqual([]);
    });

    it('reports it on a verdict that did NOT pass, where the line is what the agent wants next', () => {
      expect(kinds({ pass: false, source: undefined })).toEqual([
        InstrumentationGapKind.NO_SOURCE_MAPPING,
      ]);
    });

    it('says nothing when the element HAS a source and the verdict failed', () => {
      expect(kinds({ pass: false })).toEqual([]);
    });

    it('says nothing about stores unless the caller actually asked about state', () => {
      expect(kinds({ stateUnwatched: true, stateAsked: false })).toEqual([]);
      expect(kinds({ stateUnwatched: true, stateAsked: true })).toEqual([
        InstrumentationGapKind.NO_STORE_REGISTERED,
      ]);
    });

    /**
     * A mutation with no signal only costs something when Reticle had to INFER the outcome. If the
     * app proved it another way, nothing was lost and there is nothing to ask for.
     */
    it('says nothing about a silent mutation when the verdict was proved anyway', () => {
      expect(kinds({ domMutated: true, signalsFired: 0, pass: true, proved: true })).toEqual([]);
    });

    it('reports a silent mutation when the verdict was not proved', () => {
      expect(kinds({ domMutated: true, signalsFired: 0, pass: false })).toEqual([
        InstrumentationGapKind.NO_SIGNAL_ON_MUTATION,
      ]);
    });

    it('says nothing when the DOM did not move at all', () => {
      expect(kinds({ domMutated: false, signalsFired: 0, pass: false })).toEqual([]);
    });

    it('says nothing about a route change — the SDK observes navigation itself', () => {
      // There used to be a NO_ROUTE_SIGNAL gap here and it could never be right. It fired only when
      // a route change had been OBSERVED, and the only thing that observes one is the SDK's own
      // history patch, which is installed in every instrumented app — so its claim ("route
      // consequences cannot be asserted on this app") was false in every case it fired. Driven
      // against the bench app: a verdict asserting `{kind:"route"}` PASSED, `decidedBy` was
      // "route-change", and the same response carried the gap saying nothing had signalled it.
      // Its intended case — navigation Reticle cannot see at all — leaves this flag false, so it
      // could not catch that either. The trigger was also a prefix match on an app-chosen signal
      // NAME: an app firing `nav:changed` was told to wire a router adapter it already had.
      expect(kinds({ pass: false })).toEqual([]);
    });
  });

  it('carries the ref and the remedy, so the agent can act without another call', () => {
    const [gap] = gapsForAction({ ...clean, pass: false, source: undefined, ref: 'e12' });
    expect(gap?.ref).toBe('e12');
    expect(gap?.fix).toContain('plugin');
    expect(gap?.cost.length ?? 0).toBeGreaterThan(0);
  });

  it('reports several distinct gaps from one action', () => {
    expect(
      kinds({
        pass: false,
        source: undefined,
        domMutated: true,
        signalsFired: 0,
      }).sort(),
    ).toEqual(
      [
        InstrumentationGapKind.NO_SIGNAL_ON_MUTATION,
        InstrumentationGapKind.NO_SOURCE_MAPPING,
      ].sort(),
    );
  });

  /**
   * The pointer the gap surface exists to hand over.
   *
   * A gap is read LATER — `reticle_verify { action: "coverage" }` is the "am I done?" call, by which
   * time the `ref` it carries is very likely dead. `source` is a fact about the CODE and stays true
   * while the ref rots, so a gap about a specific control has to carry it whenever it is known.
   */
  describe('points at the code, not only at a ref that will go stale', () => {
    it('names the driven element file:line on a mutation nothing signalled', () => {
      const [gap] = gapsForAction({
        ...clean,
        pass: false,
        domMutated: true,
        signalsFired: 0,
        ref: 'e7',
      });
      expect(gap?.kind).toBe(InstrumentationGapKind.NO_SIGNAL_ON_MUTATION);
      expect(gap?.source).toBe('src/Pay.tsx:42');
    });

    it('omits it rather than guessing when the element carries no source', () => {
      const gaps = gapsForAction({
        ...clean,
        pass: false,
        source: undefined,
        domMutated: true,
        signalsFired: 0,
        ref: 'e7',
      });
      const silent = gaps.find((g) => InstrumentationGapKind.NO_SIGNAL_ON_MUTATION === g.kind);
      expect(silent).toBeDefined();
      expect(silent?.source).toBeUndefined();
    });

    /**
     * The gaps that are NOT about the driven element must not borrow its line. A store is registered
     * once at app setup and a router adapter is wired app-wide; neither lives where the click does,
     * and a pointer that sends the agent to the wrong file costs it the trip AND leaves it further
     * from the fix than no pointer at all.
     */
    it('does not attach the acted line to gaps that are not about the acted element', () => {
      const [store] = gapsForAction({ ...clean, stateAsked: true, stateUnwatched: true });
      expect(store?.kind).toBe(InstrumentationGapKind.NO_STORE_REGISTERED);
      expect(store?.source).toBeUndefined();
    });
  });

  /**
   * A zero-install lease put the reader in a site the agent does not own. The missing store is
   * still a fact, so the gap stays and coverage stays partial. The remedy must not prescribe an
   * edit to that site: nobody here can make it.
   */
  describe('a zero-install lease on a site the reader does not own', () => {
    const [gap] = gapsForAction({
      ...clean,
      stateAsked: true,
      stateUnwatched: true,
      zeroInstall: true,
    });

    it('still reports the missing store', () => {
      expect(gap?.kind).toBe(InstrumentationGapKind.NO_STORE_REGISTERED);
    });

    it('does not prescribe a change to that site', () => {
      expect(gap?.fix).not.toContain('registerStore');
      expect(gap?.fix).not.toContain('useReticleStore');
    });
  });

  /**
   * A deployed site has no folder on this machine and no build here to change. The gaps stand,
   * so coverage stays partial. No remedy may prescribe an edit to that site.
   */
  describe('a deployed origin', () => {
    it('does not prescribe registerStore for the missing store', () => {
      const [gap] = gapsForAction({
        ...clean,
        stateAsked: true,
        stateUnwatched: true,
        deployedOrigin: true,
      });
      expect(gap?.kind).toBe(InstrumentationGapKind.NO_STORE_REGISTERED);
      expect(gap?.fix).not.toContain('registerStore');
      expect(gap?.fix).not.toContain('useReticleStore');
    });

    it('does not prescribe a build plugin for the missing source mapping', () => {
      const [gap] = gapsForAction({
        ...clean,
        pass: false,
        source: undefined,
        deployedOrigin: true,
      });
      expect(gap?.kind).toBe(InstrumentationGapKind.NO_SOURCE_MAPPING);
      expect(gap?.fix).not.toContain('vite-plugin');
      expect(gap?.fix).not.toContain('build plugin');
    });
  });

  /**
   * #1146: `registerStore('app', () => state)` registers a store that `reticle_state` can read, so a
   * `state` assertion passes off it — but a bare getter has no subscribe, so the channel is still
   * unwatched. `stateUnwatched` means "no SUBSCRIBABLE store", and it reads the same whether the app
   * registered nothing, registered only a getter, or is a React app whose only store is Reticle's own
   * render meter. The gap cannot tell those apart, so it may only say what is true of all three.
   */
  describe('a store registered as a bare getter', () => {
    const [gap] = gapsForAction({
      ...clean,
      pass: true,
      stateAsked: true,
      stateUnwatched: true,
      hasCapabilities: true,
    });

    it('is not told that no store is registered', () => {
      expect(gap?.kind).toBe(InstrumentationGapKind.NO_STORE_REGISTERED);
      expect(gap?.missing).not.toContain('no store is registered');
      expect(gap?.missing).toContain('subscribable');
    });

    it('is not told its passing state assertion fell back to the DOM', () => {
      // A state predicate is answered by reading the store on demand (STATE_READ), not from the DOM.
      expect(gap?.cost).not.toContain('DOM');
    });

    it('does not claim state can be read, since these same facts also describe an app with no store at all', () => {
      // This fact object is deliberately indistinguishable (see the comment above `gapsForAction`)
      // from an app that registered nothing, or a React app whose only store is Reticle's own
      // render meter — and in those two cases nothing can be read, not even a one-off snapshot.
      // A cost that flatly says state "can at best be read as it stands" is true here but false
      // there, and the sentence has to hold for all three.
      expect(gap?.cost).toMatch(/when it can be read at all/);
    });
  });
});

describe('a green verdict that leaves an intent undischarged', () => {
  /**
   * The gap this benchmark found, and it is the expensive one.
   *
   * Measured on the bench fixture: an agent fixed a form guard, drove the app, and called a verdict
   * tool SEVEN times — every one green — then reported FIXED. The form still accepted a
   * whitespace-only service. Its closing words quoted its own patch as the evidence: "`if
   * (!service.trim()) return;` … This correctly validates the service name. VERDICT: FIXED".
   *
   * Seven verdicts about other things, and a conclusion read off the diff. `changeUndeclared`
   * cannot see this: it fires when NOTHING was declared, and here something was — just never
   * proved. The ledger already knows (`reticle_context` returns `remaining`), and no verdict
   * consulted it.
   *
   * So a passing verdict with an intent still open has to say so. Not a failure — the assertion did
   * hold — but a green that does not discharge what the run owes is not the same as done, and only
   * the ledger can tell the difference.
   */
  it('says a green does not settle what the run still owes', () => {
    const gaps = gapsForAction({
      pass: true,
      proved: true,
      openIntentCount: 2,
    } as Parameters<typeof gapsForAction>[0]);
    const kinds = gaps.map((g) => g.kind);
    expect(kinds).toContain(InstrumentationGapKind.INTENT_UNDISCHARGED);
  });

  it('names how many, so the agent knows what is left rather than that something is', () => {
    const gap = gapsForAction({
      pass: true,
      proved: true,
      openIntentCount: 2,
    } as Parameters<typeof gapsForAction>[0]).find(
      (g) => g.kind === InstrumentationGapKind.INTENT_UNDISCHARGED,
    );
    expect(gap?.missing).toMatch(/2/);
  });

  /** A red verdict proved nothing and already says so — piling this on top is noise. */
  it('stays quiet on a FAILING verdict', () => {
    const kinds = gapsForAction({
      pass: false,
      openIntentCount: 2,
    } as Parameters<typeof gapsForAction>[0]).map((g) => g.kind);
    expect(kinds).not.toContain(InstrumentationGapKind.INTENT_UNDISCHARGED);
  });

  /**
   * A bare `{ settled }` wait returns `no-fault`: the page went quiet and nothing was declared, so
   * nothing was proved. The predicate still "passed", which is why keying on `pass` alone was wrong —
   * driven on the bench fixture, a settle-only navigation produced the gap sentence "this verdict
   * passed", about a verdict whose own `because` says it is not verification. The debt is real, but
   * the agent is already being told it proved nothing, and a sentence that contradicts the verdict it
   * is attached to teaches the reader to discount both.
   */
  it('stays quiet when the verdict proved nothing, however the predicate scored', () => {
    const kinds = gapsForAction({
      pass: true,
      proved: false,
      openIntentCount: 2,
    } as Parameters<typeof gapsForAction>[0]).map((g) => g.kind);
    expect(kinds).not.toContain(InstrumentationGapKind.INTENT_UNDISCHARGED);
  });

  /** Nothing owed, nothing to say. */
  it('stays quiet when the ledger is settled', () => {
    const kinds = gapsForAction({
      pass: true,
      proved: true,
      openIntentCount: 0,
    } as Parameters<typeof gapsForAction>[0]).map((g) => g.kind);
    expect(kinds).not.toContain(InstrumentationGapKind.INTENT_UNDISCHARGED);
  });
});

describe('a subject with no SDK in it', () => {
  // A desktop application that is read through the operating system has no build plugin, no store
  // to register and no signal to fire. Advice to add them is advice nobody can act on.
  const noisy: Partial<ActionInstrumentationFacts> = {
    pass: false,
    source: undefined,
    stateUnwatched: true,
    stateAsked: true,
    hasCapabilities: false,
    domMutated: true,
    signalsFired: 0,
    changeUndeclared: true,
  };

  it('gets the advice to instrument it when it has an SDK', () => {
    expect(kinds(noisy)).toEqual(
      expect.arrayContaining([
        InstrumentationGapKind.NO_SOURCE_MAPPING,
        InstrumentationGapKind.NO_SIGNAL_ON_MUTATION,
      ]),
    );
  });

  it('gets only what the run owes when it has none', () => {
    const without = kinds({ ...noisy, noSdk: true });
    expect(without).not.toContain(InstrumentationGapKind.NO_SOURCE_MAPPING);
    expect(without).not.toContain(InstrumentationGapKind.NO_SIGNAL_ON_MUTATION);
    expect(without).not.toContain(InstrumentationGapKind.NO_STORE_REGISTERED);
    expect(without).toEqual(kinds({ changeUndeclared: true }));
  });
});
