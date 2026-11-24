/**
 * What this package borrows from `@reticlehq/core` may go down. It may not go up.
 *
 * `the-rules-stand-alone.test.ts` next door proves the rules no longer reach into the SERVER. This
 * is the same question asked about the next dependency out, and the answer today is "quite a lot":
 * 41 of 59 shipped files import core, for 54 distinct symbols.
 *
 * That is not an accident to be shamed, it is where the extraction stopped. The intent for this
 * package is that anyone implementing the Open Verification Protocol gets an engine with it — the
 * reasoning, free, for any domain. It cannot be that while it reads Reticle's own event union:
 * `EventType` and `ReticleEvent` alone are 105 of the 137 import sites, and a third party adopting
 * this would be taking on a browser contract to reason about a service, a game or a mobile app.
 *
 * `open-verification` already has the abstraction that fixes it — `Realm` in `spi/realm.ts`, the
 * thing a domain implements to supply evidence. This package references it zero times.
 *
 * So the work is real and it is not small, and the danger while it waits is not the debt: it is the
 * debt QUIETLY GROWING. Every new rule written against a Reticle noun is another site to unpick,
 * and nothing was counting. This counts. It fails when the number goes up, which is the only
 * failure that matters — a decoupling nobody has time for this month still finishes eventually if
 * it never runs backwards.
 *
 * Lower a ceiling when you lower the coupling. Raising one is the thing to argue about in a review,
 * which is the entire point of writing it down.
 *
 * The incident is this release: `@reticlehq/engine` was published under a vendor scope because it
 * could not honestly be published under the protocol's, and that gap had never been measured.
 */

import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Ceilings, not targets. Measured 2026-09-18 over shipped (non-test) sources. */
/*
 * Raised 41 -> 43, and the two are NOT the same kind of change.
 *
 * `predicate-state.ts` is a SPLIT, not new coupling. `predicate.ts` crossed the 1000-line cap while
 * the predicate language was gaining its past tense, and rule 6 says split before adding. The state
 * evaluator moved out whole: the same symbols, from the same package, on the same code path. The
 * file count is a PROXY for the coupling, and a proxy that forbids obeying another rule in the same
 * file is measuring the wrong thing here. Counting import SITES — which the symbol ceiling below
 * effectively does, and which did not move — is the honest reading of this one.
 *
 * `evidence/baseline.ts` is a real +1 and gets no such defence. It reads `STATE_READ` and `MATCH`,
 * which are wire command names, and those live in core by the rule that put them there. The
 * alternative was inlining two wire strings in the engine, which keeps this number flat by breaking
 * the rule it exists to protect — the same argument as the symbol raise below it.
 *
 * Both are the debt the header describes, and neither is the debt growing quietly: the answer is
 * still `Realm`, and this file is still the thing that stops it running backwards.
 */
/*
 * 43 -> 44 for the predicate contract (3.2), and the honest note is that I PRICED THIS WRONG.
 *
 * I quoted the move as net +3 symbols and MINUS one file, on the reasoning that
 * `predicate-schema.ts` would leave the engine entirely and take `ElementQuerySchema` with it. The
 * symbols landed exactly at +3. The file half was wrong, and measuring is what said so: the file
 * did not leave, it SPLIT. The contract went to core and the reasoning stayed, so the same file
 * still imports core for `PredicateKind`, `ElementQuery` and `ElementDescriptor` — and `property.ts`,
 * which imported nothing from core before, now imports the assertion type it evaluates.
 *
 * Both halves could be routed through a sibling to keep this number flat. That is laundering, it is
 * the thing this guard exists to catch, and the header three paragraphs up says a raise is the
 * thing to argue about rather than the thing to avoid. So: the file count went UP by one, the
 * estimate that said otherwise was mine, and it is written here rather than quietly corrected.
 */
/*
 * 44 -> 45 for the `compare` predicate's evaluator, `predicate-compare.ts`.
 *
 * It could have gone into `predicate-eval.ts`, which already imports core, and kept this flat. That
 * file is 850 lines and this is 250, so the file cap (rule 6) would have forced the same split one
 * commit later. It borrows nothing the other evaluators do not already borrow except the two
 * constants below, and it reads events the way `evalNet` and `evalSignal` do, so it goes with the
 * rest when `Realm` arrives.
 */
/*
 * 45 -> 46 for `write-answer.ts`, and it is a SPLIT like `predicate-state.ts`.
 *
 * `contradiction-evidence.ts` crossed the 1000-line cap when the `response-ignored` check for a
 * waiting control (#2115) landed on top of main. Rule 6 says split, so the check moved out whole.
 * It imports `EventType`, `asString` and `ReticleEvent`, which the file it left already imports, so
 * the symbol ceiling does not move. Importing them through `contradiction-evidence.ts` would keep
 * this number flat, and that is the laundering this guard exists to catch.
 */
/*
 * 46 -> 49 where two lines of work met, and every step is a SPLIT like `write-answer.ts`
 * above. Main recorded 47 and this branch recorded 48 on their own trees; the merged tree
 * measured 48, and the pagination split below takes it to 49.
 *
 * Main took 46 -> 47 for `write-identity.ts`. `contradiction-evidence.ts` sat at the
 * 1000-line cap when the review of #2387 asked for doc comments back that the cap had
 * squeezed out. Rule 6 says split, so the write-identity cluster moved out whole. It imports
 * `NEXT_ACTION_FIELD`, `REQUEST_SHAPE_FIELD`, `asString` and `ReticleEvent`, which the file
 * it left already imported, so the symbol ceiling does not move — and the first two leave
 * that file's import list with the cluster, so its own count drops.
 *
 * This branch took 46 -> 48 for the two halves of the #1521 write identity.
 * `contradiction-evidence.ts` crossed the 1000-line cap again when the body SHAPE fingerprint
 * joined the write identity, so `WriteIdentity` and `identityOf` moved out whole to
 * `disagreement/write-identity.ts`. `contradictions.ts` crossed the same cap when the
 * indistinguishable-pair rule landed, so that rule moved out whole to
 * `indistinguishable-writes.ts`. Each new file borrows only names the file it left already
 * borrowed, so the symbol ceiling below moves only for the one new wire name the change
 * itself added. Routing either through its old home to keep this number flat is the
 * laundering this guard exists to catch.
 *
 * One more for `stalled-pagination.ts`, split out of `contradictions.ts` in the same merge:
 * that file crossed the 1000-line cap when the two lines met, and the pagination rule moved
 * out whole. It borrows `EventType`, `ContradictionKind` and `ReticleEvent`, all already
 * borrowed, so the symbol ceiling does not move.
 */
const MAX_FILES_IMPORTING_CORE = 49;
/**
 * Raised by one, deliberately, and this is the argument for it.
 *
 * `duplicate-request` fired on legitimate sequential writes because method plus URL cannot tell two
 * different payloads apart, and the field that can — the page's body-shape fingerprint — is a name
 * that crosses the wire, so it belongs in core and nowhere else. Inlining the string in the rule
 * would have kept this number flat by breaking the rule the number exists to protect.
 *
 * It is one more symbol on the SAME file that already imports core, so the file count is unmoved.
 * A realm-shaped engine takes the request's identity from the realm, and this goes with the rest.
 */
/*
 * 55 -> 58 for the predicate contract (3.2). Measured, and exactly what it was priced at.
 *
 * `Predicate`, `PredicateSchema`, `PropertyAssertion` and `propertyAssertionSchema` come IN (+4);
 * `ElementQuerySchema` goes out with the union that was its only borrower (-1).
 *
 * This is the one raise here that makes the number it guards MORE honest rather than less. The
 * header's complaint is that the engine reads Reticle's own nouns, so a third party adopting it
 * takes on a browser contract to reason about a service. A predicate is not one of those nouns: it
 * is the language a claim is written in, it is what `FlowStep.expect` now holds, and core is where
 * anything that crosses the wire belongs. Four of these five names are the engine borrowing its own
 * vocabulary back from the package that should always have owned it.
 *
 * `EventType` and `ReticleEvent` are still the real debt, still most of the import sites, and still
 * the thing `Realm` exists to fix. Unchanged by this.
 */
/*
 * 58 -> 59 for the Server Action write identity, and it is the same case as the fingerprint above.
 *
 * Every Server Action POSTs to the page's own URL, and the header that names the action is the only
 * thing that separates two of them — so `duplicate-request` pooled the calls as an unknown identity
 * and accused a page of a double submit it never made. `NEXT_ACTION_FIELD` is a name that crosses
 * the wire, so it lives in core and the engine borrows it; inlining the string in `identityOf`
 * would keep this number flat by breaking the rule the number exists to protect. It joins
 * `REQUEST_SHAPE_FIELD` in the same `identityOf` and the same import, so the file count is unmoved.
 * A realm-shaped engine takes the request's identity from the realm, and this goes with the rest.
 */
/*
 * 59 -> 62 for the `compare` predicate: `CompareAs` and `NetBodySide` are the values an agent writes
 * into `as` and `body`, which cross the wire and so live in core (rule 3 forbids spelling them here),
 * and `compareSourceClauses` is the structural reader core, the engine and the server all walk a
 * comparison with. The source TYPE is derived from `Predicate` rather than imported, because that one
 * could be. Like the predicate contract above, these are the claim language, not Reticle's event nouns.
 */
/*
 * 62 -> 64 for how a route change happened.
 *
 * A `replaceState` that keeps the pathname records UI state in the URL. The blank-destination rule
 * has to tell that from a navigation, and the field plus its three values cross the wire, so they
 * live in core. Inlining them in `isSamePathnameReplace` would keep this number flat by breaking
 * the rule the number exists to protect. Both join the import `contradiction-evidence.ts` already
 * has, so the file count is unmoved.
 */
/*
 * 64 -> 65 for why a response body is absent (#1520).
 *
 * The SDK stamps `responseBodyReason` on a body it skips with capture on (a stream, a binary type,
 * a failed read), and `evalNet` picks the remedy by that value: "enable captureNetworkBodies" was
 * printed for a stream that capture had skipped on purpose. The values cross the wire, so they live
 * in core as `ResponseBodyReason`. Inlining the three strings in `unrecordedBodyReason` would keep
 * this number flat by breaking the rule it protects. It joins the import `predicate-eval.ts`
 * already has, so the file count is unmoved.
 *
 * 65 -> 67 for the settled field read: `FieldChangeKind` and `FieldChangeField`.
 *
 * A controlled checkbox renders by setting the `checked` property, which is not an attribute
 * mutation, and the field event from the input itself is the user's keystroke. The kind and the
 * before/after fields that distinguish a render from a restore cross the wire, so they live in
 * core. Same argument as the route-change names: spelling them in the engine would keep this
 * number flat by breaking the rule it protects. They join the import `contradiction-evidence.ts`
 * already has, so the file count is unmoved.
 *
 * 67 -> 68 for which channel a settle waits on: `SettledChannel`.
 *
 * A counted `net` check gates on a settle that reads the network only, so a running animation does
 * not hold it open until it times out. The value is a predicate field, it crosses the wire in a saved
 * flow, so it lives in core. Spelling `'network'` here would keep this number flat by breaking the
 * rule it protects. It joins the import `predicate-eval.ts` already has, so the file count is unmoved.
 *
 * 68 -> 69 for the `match` command's `fullText` argument, the same case as the raises above it.
 *
 * A `text` predicate's `satisfies` was graded on the 80-character display form of the element's
 * text, so the evaluator has to ask the page for all of it. The argument's name crosses the wire,
 * so it lives in core as `MatchArg` and rule 3 forbids spelling it here; inlining the string would
 * keep this number flat by breaking the rule the number exists to protect. One more symbol in the
 * two files that already import core, so the file count is unmoved. The bound it asks for,
 * `TRANSPORT_LIMITS.MAX_FULL_TEXT`, is a constant the engine already borrowed the container of.
 *
 * 69 -> 71 for evicted buffer evidence (#1231).
 *
 * `channelsReadBy` maps a failing clause to the event-history channels it reads, and `Predicate`
 * is the type alias the blind-spot check imports to walk the predicate tree. Both cross the
 * engine/core boundary. They join the import `blind-spots.ts` already has, so the file count is
 * unmoved.
 */
/*
 * 71 -> 72 for a canvas that changes on its own (#1525).
 *
 * `canvasPaint` tells a change the SDK's poll found from one an act's digest found, so a chart on
 * a timer is not read as the render of a click. The trigger crosses the wire, so it lives in core as
 * `CanvasTrigger` and rule 3 forbids spelling it here. It joins the import
 * `contradiction-evidence.ts` already has, so the file count is unmoved.
 *
 * 72 -> 74 for a request whose page unloaded before its answer (#1944).
 *
 * The daemon carries such a request into the next document's session with two flags, and their
 * names cross the wire, so they live in core as `DepartedNetField`. `neverAnswered` is the one rule
 * for "this pending can never close", shared by the settle predicate, the act's settle wait and the
 * contradiction pass. Copying it here would give the engine and the server two rules for one
 * question again. Both join imports that `event-filters.ts`, `contradiction-evidence.ts`,
 * `contradictions.ts` and `predicate-eval.ts` already have, so the file count is unmoved.
 *
 * 74 -> 75 for `isFadedReason`. The browser writes the reason and the engine reads it. The prefix
 * was copied in both packages, so a reworded reason would break the match with no failing test.
 * The shared prefix lives in core, the same case as `UNREACHABLE_NOTICE_PREFIX`.
 *
 * 75 -> 76 for describing property assertions in unsettled wait targets (#2400).
 *
 * `describePropertyAssertion` formats a property assertion for claims and wait phrases.
 * Sharing it avoids duplicating the property wording logic between core and engine.
 */
/*
 * 76 -> 78 for the body SHAPE fingerprint (#1521), the same case as `REQUEST_SHAPE_FIELD` and
 * `NEXT_ACTION_FIELD` above. This branch counted the step 74 -> 75 and main recorded 76 by
 * the two steps above; measured on the merged tree the count is 78, because `INSIDE_FIELD`
 * crossed with the wait-target work above beside `describePropertyAssertion`, and the shape
 * field's name is new on both lines.
 *
 * The page now sends two discriminators for a request body: the salted hash that says what the
 * body WAS, and the shape fingerprint that says what it LOOKED like. The pair is what lets the
 * engine report two sends it could not tell apart instead of calling them the same write or a
 * clean pass. The shape field's name crosses the wire, so it lives in core as
 * `REQUEST_BODY_SHAPE_FIELD` and the engine borrows it; inlining the string in `identityOf`
 * would keep this number flat by breaking the rule the number exists to protect. It joins
 * `REQUEST_SHAPE_FIELD` in the same `identityOf`, so the file count above moves only by the
 * split, not by this name.
 */
const MAX_DISTINCT_SYMBOLS = 78;

/*
 * `node:path`'s dirname, not a hand-rolled one.
 *
 * This file shipped with `p.slice(0, p.lastIndexOf('/'))`, which is POSIX-only: on Windows
 * `fileURLToPath` hands back `D:\a\...\engine\src\<file>.ts`, there is no `/` in it, and the
 * whole expression collapses to `''`. `PACKAGE_ROOT` became `..`, `git ls-files` ran somewhere else
 * and returned nothing, and every ceiling below passed over an empty list. The `windows` CI job
 * caught it on the first run -- via the two negative controls in this file, which is the entire
 * reason they are here.
 */
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Shipped sources only: a test may lean on core to build a fixture without binding the product. */
function shippedSources(): string[] {
  const out = execFileSync('git', ['ls-files', 'src/**/*.ts'], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
  });
  return out.split('\n').filter((f) => f.length > 0 && !f.includes('.test.'));
}

interface Coupling {
  readonly files: number;
  readonly symbols: ReadonlySet<string>;
}

function couplingToCore(): Coupling {
  const symbols = new Set<string>();
  let files = 0;
  for (const rel of shippedSources()) {
    const text = readFileSync(join(PACKAGE_ROOT, rel), 'utf8');
    const statements = text.match(/import[^;]*from '@reticlehq\/core'/g) ?? [];
    if (0 === statements.length) continue;
    files += 1;
    for (const statement of statements) {
      const braced = /\{([^}]*)\}/.exec(statement);
      if (null === braced) continue;
      for (const raw of (braced[1] ?? '').split(',')) {
        const name = raw.replace(/\btype\b/, '').trim();
        if ('' !== name) symbols.add(name);
      }
    }
  }
  return { files, symbols };
}

describe('what the engine borrows from @reticlehq/core', () => {
  it('finds the sources at all, so a ceiling cannot pass over an empty list', () => {
    // The negative control. `git ls-files` run from the wrong directory returns nothing, and every
    // assertion below would then pass by measuring no code whatsoever.
    expect(shippedSources().length).toBeGreaterThan(30);
  });

  it('still matches real imports, so the regex has not silently stopped matching', () => {
    // The other way this goes vacuous: a formatting change to how imports are written would drop
    // the count to zero and read as a finished decoupling.
    const { files, symbols } = couplingToCore();
    expect(files).toBeGreaterThan(0);
    expect(symbols.size).toBeGreaterThan(0);
  });

  it('does not spread to more files than it already reaches', () => {
    const { files } = couplingToCore();
    expect(
      files,
      `${String(files)} shipped engine files import @reticlehq/core, ceiling ${String(MAX_FILES_IMPORTING_CORE)}. ` +
        'If you lowered it, lower the ceiling in this file. If you raised it, that is the decoupling ' +
        'running backwards — the protocol cannot ship an engine that needs a browser contract.',
    ).toBeLessThanOrEqual(MAX_FILES_IMPORTING_CORE);
  });

  it('does not borrow more distinct symbols than it already borrows', () => {
    const { symbols } = couplingToCore();
    expect(
      symbols.size,
      `engine borrows ${String(symbols.size)} distinct symbols from @reticlehq/core, ceiling ` +
        `${String(MAX_DISTINCT_SYMBOLS)}. A NEW name here is a new thing to unpick later: prefer ` +
        'expressing the rule over the protocol vocabulary in `open-verification`.',
    ).toBeLessThanOrEqual(MAX_DISTINCT_SYMBOLS);
  });
});
