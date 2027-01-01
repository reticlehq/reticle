// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildSync } from 'esbuild';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * How much JavaScript a page downloads just for loading the SDK, and a ceiling on it.
 *
 * This is the number a developer actually pays. It is not "how big is the package": most of what a
 * package contains is only downloaded if something reaches it, and the whole point of the work this
 * check watches over is that the in-page panel is now reached for only when somebody wants it.
 *
 * So it is measured the way a real app would produce it: bundle the entry the way a bundler does,
 * follow only the imports that happen on the way in, and add up what comes back. An earlier version
 * of this check added up every file in the build folder instead, which counted the test files, and
 * -- worse -- could not have seen the improvement it existed to motivate, because deferring
 * something does not make its file go away.
 *
 * The panel is what makes Reticle visible while an agent drives, and it is the moment somebody first
 * understands what the tool does. It earns its place in the product. It does not earn its place in
 * every page load: during ordinary development almost no page ever connects to an agent, and until
 * one does the panel is a third of a megabyte nobody looked at.
 *
 * Two numbers are pinned. The first is what a page pays on the way in, which may not grow. The
 * second is how much of the panel is STILL paid for on the way in, which is what would creep back
 * if somebody named one panel constant from a file that loads early. That has already happened
 * once: a single z-index dragged the panel's whole stylesheet into the first load, a hundred
 * kilobytes reached through one integer.
 */

const PACKAGE_ROOT = join(__dirname, '..');
const DIST_ENTRY = join(PACKAGE_ROOT, 'dist', 'index.js');
/** How esbuild names `DIST_ENTRY` in its metafile: with forward slashes on every platform. */
const ENTRY_SUFFIX = 'dist/index.js';

/**
 * Measured 2026-09-10, after the panel was made something a page fetches when it wants it.
 *
 * First load went from 346,088 B to 219,545 B. The ceilings are set a little above what was
 * measured, so an ordinary change does not fail on rounding; raising either one needs a reason
 * written here, the way the tool-surface budget does.
 */
/*
 * Raised by 100 B for the learned-guards contract, and the reason is recorded because the guard
 * asks for one.
 *
 * Adding `learned` to `FlowFileSchema` cost this bundle 89 bytes — proven by reverting only that
 * file and watching the check pass. It is a zod schema built at module scope, so the bundler cannot
 * drop it even though a browser never validates a flow FILE; flow files are read and written by the
 * daemon.
 *
 * Then 41 more for `cleanRuns` on the same schema. THREE schema additions have now moved this
 * number, and that pattern is the real finding rather than any of the three amounts.
 *
 * `core`'s barrel does `export * from './artifacts/flow-types.js'`, the SDK imports the barrel in
 * 151 places, and zod schemas are built at module scope so the bundler cannot drop them. A browser
 * never validates a flow FILE — flows are read and written by the daemon — so every page load in
 * every instrumented app carries a schema it can never use, and it grows whenever the daemon's file
 * format does.
 *
 * Nobody has measured what ALL of it costs; the three increments only prove the channel exists.
 * The fix is to stop re-exporting flow artifacts from the barrel the SDK imports (core has a
 * `./artifacts` subpath already), which is free while core is unpublished and is not free after.
 * Raising this constant a fourth time is the wrong answer.
 *
 * The fourth raise, 200 B, is a DIFFERENT kind and the distinction is the point. The three above
 * were dead weight — a flow-file schema a browser can never use. This one is the recorder writing
 * each step's source file, which is functionality, and it is what lets a saved flow say which
 * source files it covers. Measured before it: `verify { action: "change" }` on two edited files
 * replayed FIFTY-TWO flows, took 46 seconds, and answered `unknown`, because not one flow could say
 * what it covered. `sourceFromDom` was already in the bundle — `a11y.ts` uses it — so this is the
 * recorder's own code, not a new dependency.
 *
 * A ceiling is for catching weight nobody chose. Paying 200 B to turn a 46-second `unknown` into a
 * scoped answer is a choice, and it is written here so the next reader can disagree with it.
 *
 * The fifth raise is 57 B for four fields: `scrollLeft`, `scrollWidth`, `clientWidth`, `overflowX`.
 * `inspect` reported the Y axis only, so a scrolling panel was diagnosable and a clipped label was
 * not — and `text-overflow: ellipsis` is the one CSS property whose whole job is to hide the
 * evidence that content did not fit. Four numbers make the most common visual defect on the web
 * READABLE rather than something an agent has to infer from a picture. At roughly 14 bytes a field
 * this is the best ratio in the file.
 *
 * The sixth raise is 649 B for the paint context — an ancestor-chain walk for the five properties
 * that change how an element rasterises without changing its own computed style. It is the largest
 * raise here and the easiest to justify: it is the one regression this project has MEASURABLY lost
 * to a screenshot. `filter: hue-rotate` on an ancestor moved 21,393 pixels while the element's own
 * style stayed byte-identical, and the answer was readable from inside the whole time — we were
 * composing nothing.
 *
 * 649 bytes once, against 1,365 image tokens EVERY look, for an answer a screenshot cannot give at
 * any price: which element and which property. This is the trade the ceiling exists to make
 * visible, and it is the right way round.
 */
/**
 * 237_600 since the input vocabulary was completed: `tap` (a real touch sequence, not a click under
 * another name), bidirectional and horizontal `scroll`, a held key with its auto-repeat, multi-key
 * combos released in reverse, and a `zoom` that refuses in-page.
 *
 * +2,893 B measured, and paid by every page load including the ones no agent ever connects to. It
 * buys gestures that were previously undriveable rather than merely awkward: a `touchstart`
 * handler never ran for a synthetic click, and a page could be scrolled forward but never back.
 */
/*
 * Raised to 237_760 for the three fields that let a flow describe its own safety: a step's `effect`
 * and `id`, and a flow's `requires`/`ensures`. 79 B, and the page pays them because a zod object is
 * not provably side-effect free, so the barrel retains the flow schemas whether or not a page ever
 * validates one. That is the same reason `flow-step-tool.ts` was split out, and the same reason this
 * ceiling exists at all.
 *
 * What the 79 bytes buy: `effect: "commits"` is what lets a resume REFUSE to re-drive a prefix that
 * charges a card. Resuming re-drives the steps before the one you asked for — it cannot restore
 * state — and until a step could say what it does, the only thing that could refuse was the surface
 * profile, which answers for the realm and cannot see that one click in a harmless browser journey
 * takes payment. A silent re-send is not a slow page; it is somebody's money.
 *
 * The cheaper alternative was considered and rejected: `StepEffect` itself was first put in
 * `flow-constants.ts`, which the recorder imports for `FLOW_FILE_VERSION`, and that shipped the
 * whole enum to every page. Moving it to a leaf of its own bought back exactly 1 byte, so the cost
 * is the SCHEMA and not the vocabulary. Splitting the flow schemas further is
 * the way to stop paying it, and that is its own commit rather than a line in this one.
 */
/*
 * 237_760 -> 238_100, for the first-run tour to exist at all. 171 B measured.
 *
 * The tour is a carousel drawn over the user's own app the first time it loads instrumented. What it
 * replaces reached nobody: a pointer somebody had to choose to follow, behind a
 * `process.stdout.isTTY` check that is `undefined` through every pipe.
 *
 * What is NOT in this number is the point. The slides, their prose and ~3 kB of CSS sit behind a
 * dynamic `import('./presenter/tour/tour.js')` inside the block that already lazy-loads the panel,
 * and the shared step list is a `@reticlehq/core/tour` SUBPATH rather than a root export — the
 * first attempt put it on core's root entry and this guard caught 2 kB landing on every page load,
 * plus 14 kB more when the project id was read through a panel-side helper instead of the reader
 * `reticle.ts` already owns. Both were fixed rather than absorbed. The 171 B left is the mount call
 * itself, which a page cannot avoid downloading if the tour is ever to appear.
 */
/*
 * 238_100 -> 239_100, for a modal that mounts in a bare div. 222 B measured.
 *
 * The observer flushed on rAF and reported a mutation only when the mounted subtree carried
 * something it recognised, so a dialog rendered into an unadorned `<div>` read as SILENCE — and
 * silence is evidence here: it is what `settled` waits for and what an absence-derived finding
 * rests on. A modal that opened correctly could therefore be reported as a control that did
 * nothing, which is the false negative this product exists to refuse.
 *
 * Raised by 1,000 rather than to the measurement, per the note above: an ordinary change should
 * not fail on rounding.
 *
 * The structural fix named further down this file is still available and still unspent: moving
 * `verdict/verification-run` behind a `core` subpath takes back its own 3,635 B and the
 * protocol barrel's 8,352 B with it, about 12 kB. That is a public-surface change to
 * `@reticlehq/core` and wants deciding rather than doing under a size guard — but it is the
 * reason this ceiling keeps climbing, and every raise borrows against it.
 */
/*
 * 239_100 -> 240_100, for the harness offer on the impact snapshot. 18 B measured.
 *
 * The HUD advertises the free harness months, which means the snapshot schema it parses has to carry
 * whether they have been claimed. The schema lives in `core` and rides the first load; the CARD —
 * markup, copy and styles — lives in the panel and stays deferred, which is why this is eighteen
 * bytes and not two kilobytes. Anything more than a few fields of it appearing here would mean the
 * advert had leaked onto every page load of every user, and that is the thing this guard should
 * refuse.
 *
 * Raised by 1,000 rather than to the measurement, per the note above.
 */
/*
 * 240_100 -> 241_100, for the request-body shape fingerprint. 104 B measured.
 *
 * `duplicate-request` accused two legitimate sequential writes to one endpoint of being a double
 * submit, because method plus URL is all it had: the body that tells them apart is not captured by
 * default, and capturing it would put passwords and tokens on the wire for every request. The page
 * instead hashes the body's SHAPE — sorted key names, value types, total length — which is a
 * hundred bytes of recursion over a parsed body and no new dependency.
 *
 * Every page load pays it, and it buys something every page load uses: the rule runs on every
 * action window, and its false positives were degrading otherwise-clean verdicts to unknown.
 *
 * Raised by 1,000 rather than to the measurement, per the note above.
 */
/*
 * 241_100 -> 242_300, for the form-field observer. 1,115 B measured, the largest single raise here.
 *
 * It buys the one channel the SDK did not have. `value` has been in the DOM observer's attribute
 * allowlist all along and that observer runs with `attributeOldValue: true` — and it has never once
 * fired for a React input, because React and every controlled component set the PROPERTY and
 * `MutationObserver` watches attributes. So a field's value was readable on demand and there was NO
 * EVENT to cite: "this field held its value across the re-render" could not be asserted, and a
 * write the app silently dropped left no trace anywhere. Two named incidents sit on that gap.
 *
 * The bytes are mostly redaction, and that is the part that cannot be cut: a form is where somebody
 * types their password, their card number and their address, so the observer has to decide per
 * field whether the value may ride out at all, and it consults the same policy the rest of the wire
 * does rather than carrying a second copy of the rule. A cheaper version that emitted values
 * unconditionally would be smaller and must never ship.
 *
 * Raised by 1,200 rather than to the measurement, per the note above.
 */
/*
 * 242_300 -> 240_300. LOWERED, for the first time, and by finding what the earlier notes kept
 * promising somebody would find. Measured 239,247.
 *
 * A step's `expect` became a `Predicate`, which added `verdict/predicate.js` (3,739 B) and
 * `artifacts/flow-expect-flat.js` (2,483 B) to every page load — 6,222 B over the ceiling, for a
 * schema a browser never runs. The metafile said both were reached only through
 * `artifacts/flow-types.js`, and flow-types was reached only because it re-exported two constants
 * from `flow-step-tool.js`.
 *
 * `flow-step-tool.ts` was split out of `flow-types.ts` to end exactly this, and its own header says
 * so. The convenience re-export put the module back on the barrel's path to those constants and
 * undid the extraction silently. Naming the leaf directly on the barrel took back the 6,222 B AND
 * the 3,243 B of flow schemas that had been riding in since before the split — 9,465 B total.
 *
 * So the debt the five raises above kept deferring is partly paid, and the ceiling comes down
 * rather than keeping the winnings as slack: slack is what the next creep hides in. 1,000 B of
 * headroom, per the rounding note above.
 *
 * Still unspent, and still the bigger number: `verdict/verification-run` (3,645 B) and the protocol
 * barrel behind it. Same defect, same fix, a public-surface decision rather than a size-guard one.
 */
/*
 * 240_300 -> 241_300, for bounding a repeating uncaught error. 531 B measured on this tree
 * (239,903 -> 240,434), not the 91 B it measured where it was written: the base had moved.
 *
 * An uncaught error is recorded as an event, and recording it can raise the same error, so the path
 * feeds itself: one repeating `TypeError` wrote a session's event log until it filled the disk
 * (#986). The limiter lets the first few occurrences through, then only order-of-magnitude
 * checkpoints, so a runaway costs O(log n) events instead of O(n). It has to be spent in the page:
 * the daemon cannot decline what the SDK has already sent, and the send is the cost.
 *
 * Raised by 1,000 rather than to the measurement, per the note above.
 */
/*
 * 241_300 -> 242_300. 606 B measured on this tree (240,731 -> 241,337) across four changes, each of
 * which runs where the page is, not in the deferred panel: CSP violations reaching the console
 * channel (a false green on absent-console assertions), the library-modal check that gives Escape
 * back to Radix/MUI dialogs, a dblclick that dispatches the two clicks a browser does, and naming
 * the editor when `type` cannot write into it. Raised by 1,000, per the note above.
 */
/*
 * 242_300 -> 243_400, for HUD usage telemetry and copying annotations. 242,377 B measured on this
 * tree. The metafile names what stays on the way in: the `hud.used` payload schema and its three
 * small enums (the wire schema registry is loaded with every page), and the 330 B that formats marks
 * as a prompt, which rides with the annotator because the annotator is itself a first-load export.
 * The control LIST did land here first, at 1,040 B, through core's root barrel into a chunk shared
 * with the lazy panel; it moved to the `@reticlehq/core/hud` subpath and left. Raised by 1,000 over
 * the measurement, per the note above.
 */
/*
 * 243_400 -> 244_500, for driving SVG targets and ARIA checkboxes. 602 B measured on this tree
 * (242,895 -> 243,497): actions accept an SVGElement, and check/uncheck click a `role="checkbox"`
 * or `role="switch"` and refuse to report success when `aria-checked` did not move. Both run where
 * the page is. Raised by 1,000 over the measurement, per the note above.
 */
/*
 * 244_500 -> 245_700, for summarizing data: and blob: URLs. 411 B measured on this tree
 * (244,279 -> 244,690): the shared network URL redaction now collapses an embedded URL to its type
 * and size, and that redaction runs where the page records the request. Raised by 1,000 over the
 * measurement, per the note above.
 */
/*
 * 245_700 -> 246_700, for the snapshot's depth-cut marker (this branch) beside the store snapshots
 * that let a Pinia or Svelte mutation diff: together 245,705 B measured on main with both, over the
 * old ceiling by 5. Raised by 1,000 over the measurement, per the note above.
 *
 * `press` reaching a real keyboard (a document key through the driver's keyboard) is the first
 * change to spend that headroom, and it spends more than there is. This paragraph first read
 * 246,182 -> 246,331 B and "did NOT move this number"; re-measured on current main it is
 * 246,669 -> 246,917, over the 246,700 ceiling by 217. The stale pair is called out rather than
 * quietly replaced, because carrying a measurement across a rebase is how a ceiling note stops
 * describing the tree it is supposed to describe.
 *
 * So the raise is HERE, in the commit that first goes over, and not in the branches stacked above
 * it: a stacked branch cannot raise a ceiling its own commit does not carry, and CI reads each one
 * on its own. Measured ref by ref, by building each and rerunning this same bundler: main 246,669;
 * this commit 246,917; the held key and the physical `code` 246,924; the modifier flags, the release
 * cleanup and the reported hold 247,238.
 *
 * Attributed by rebundling, not guessed. Across the whole stack: `actions-press.js` 2,080 -> 2,372
 * (+292), `core/wire/global-press.js` 328 -> 576 (+248), the new `core/wire/hold.js` (+86), and
 * `actions.js` 8,725 -> 8,629 (-96) as the press branches move out of it. The remaining +125 is
 * chunk-splitting overhead rather than an input: the per-input column sums to 4,107 B short of the
 * total on this tree, up from 4,068.
 *
 * `global-press.js` is on the path because the page asks `pressKeysFromArgs` whether a press named
 * `keys`, which is what routes a multi-key press to the dispatcher that can spell it. That reader
 * and the server's are the same function on purpose; the alternative is the page and the daemon
 * disagreeing about what `keys` means. Two plausible ways to avoid even that were tried and both
 * were wrong:
 *
 * Moving `MODIFIER_ALIASES` into its own module changed the bundle by ZERO bytes — the table is only
 * referenced from `pressModifiersFromArgs`, which no page code calls, so esbuild already drops it. A
 * probe of the shipped text for `option`/`command`/`super` reads PRESENT either way, because the
 * BROWSER package's own `pressModifiers` contains the same aliases; that probe cannot tell the two
 * tables apart and must not be used as evidence.
 *
 * And routing the page's `pressCode` through core's `explicitCodeFromArgs` — a symbol only the daemon
 * needs — cost 77 B of every page load for a string check the page already did. Sharing is not free
 * when only one side needs the shared thing.
 *
 * `hold.js` arrives in the branches above because `actions.ts` calls `clampHoldMs` for the synthetic
 * hold too. A shared helper that lives on only one side is exactly how the same `holdMs` ends up
 * holding for longer through one route than the other, which is the defect the clamp exists to stop.
 *
 * Raised by 1,000 over the measurement (247,238), rounded down to the hundred, per the note above.
 *
 * Raised again to 249,700 when the project-chosen test-id attribute (#1395) met this release's HUD
 * work: every query, observer and recorder now reads the attribute name instead of a literal, and
 * the two together measured 248,736.
 *
 * Raised to 250,800 when an act started reporting which of several same-named controls it hit, so a
 * recorded step replays the same one: measured 249,804.
 *
 * Raised to 251,800 when page health started naming the desktop window (Tauri's label) and the
 * status its document was served with, so a hidden 404 webview is never taken for the app: 77 B,
 * 250,752 -> 250,829 measured on this tree.
 * Raised to 253,000 (252,035 measured) when the storage observer began skipping the SDK's own
 * keys: the list has to be on the page for the observer to read it, not only in the lazy HUD.
 */
/*
 * Raised to 256,200 for target-specific overflow visibility. Rebuilding this tree with only the
 * a11y and visible-text production changes removed measured 252,517 B; restoring them measured
 * 256,176 B (+3,659 B). This buys composed ancestor clipping and positioned containing-block
 * handling so an Expand click proves newly visible text instead of reporting `already_true`.
 * The per-pass CSS/clipping cache adds 243 B versus the first PR revision and avoids repeat
 * ancestor/style reads on unclipped lists. Only hidden/clip constrain visibility; auto/scroll
 * keep their previous semantics. No dependency or protocol schema was added. Re-measured at
 * 256,176 B after merging main. Main then gained the keypress key codes, the image-alt check and the
 * unreachable-warning text, and the merge measured 256,653 B; the ceiling is that rounded up to the
 * next hundred. The impact snapshot schema then gained `instrumentation` (the tab's coverage and
 * the coding-agent prompt the HUD copies), measured at 256,728 B on its own.
 *
 * Then the panel's Run Harness and Stop: two control kinds and the running drive on the impact
 * snapshot, whose schema loads with every page; without the drive on the snapshot the panel cannot
 * know when to show Stop. Both together measured at 256,871 B; rounded up to the next hundred.
 *
 * Then `route.change` started carrying how the URL moved. The page is the only place that knows
 * whether it was `pushState`, `replaceState`, or the session history moving, so that vocabulary has
 * to be in the first load. Measured with everything above at 257,020 B; the ceiling is that
 * rounded up to the next hundred.
 */
/*
 * Raised for request-body identity on bytes and forms (#1347). A JSON body a client encoded to
 * bytes (Flutter web, gRPC-web) and a FormData upload carried no fingerprint, so every write to such
 * an endpoint pooled into one unknown identity and a correct fan-out graded
 * `unknown / duplicate-request`. The fingerprint has to run in the page at send time, so it cannot
 * be deferred. Measured 257,598 B merged with main at 256,871 B (+727 B); the ceiling is that
 * rounded up to the next hundred.
 *
 * Merged with main after #1479's route.change vocabulary landed: 257,747 B. The ceiling now carries
 * ~1KB of headroom above the measurement, so the next small PR does not have to move it.
 *
 * THE CONVENTION FROM HERE ON: the ceiling is the last measurement plus 1,000 B of headroom. When a
 * change goes over, raise it BY the headroom (new measurement + 1,000), never TO the measurement.
 * "Measured, rounded up to the next hundred" left ~30 B of room, so every PR that added bytes had
 * to touch this constant and any two of them conflicted in the merge queue: #1479 and #1484 both
 * raised it on 2026-10-09. Measured 257,747 B on main after both landed; ceiling 258,747.
 *
 * The HUD round on feat/hud-clarity (Harness page and switch, the one-driver-per-log split that
 * tags every narration with who sent it) measured 258,797 B; ceiling 259,797 by the convention.
 *
 * Step screenshots: 260,113 B. Not the renderer, which loads only when a picture is first drawn,
 * but the run artifact's screenshot schemas, built at module scope in core's barrel (the channel
 * the notes above name), and the one `render` command registration. Ceiling 261,113.
 *
 * Reading the page as a person reads it, from a persona drive where three goals the page plainly
 * showed could not be proved: content below the fold of a scrolling main graded hidden, a phrase
 * split across two flex items ("found by" / "CI") never matched, and the page tree dropped a
 * sentence's inline `<code>`. All three are answered in the page, at read time. With them, the DOM
 * observer's secret-field redaction (a typed password reached the session journal in clear) and the
 * refusal to act inside a closing menu. Both branches together, measured after the merge:
 * 262,750 B; ceiling 263,750 by the convention.
 *
 * The page saying which coverage markers its own elements carry (the `markers` command): the
 * Harness gate refused a fully instrumented app at 75% because only an acted control could show
 * them. Answered before the panel paints, so it cannot wait on a lazy chunk (which measured larger).
 * 263,856 B; ceiling 264,856.
 *
 * The outward-action gate: a Harness click on Invite, Send, Remove, Pay… is refused unless the
 * person's request asked for it (the Harness invited a stranger into a customer's workspace). It is
 * judged at the click, so it cannot load later. 265,619 B; ceiling 266,619.
 *
 * A run pairs each screenshot with its check by the journal action both came from (an optional
 * `actionId` on the core run schemas, which the page bundle carries with the rest of core): an
 * issue lost its picture whenever one check in the run took none. 266,660 B; ceiling 267,660.
 *
 * Re-drive gaps: the run artifact's optional `agentClaim` (core's schema, built at module scope in
 * the barrel) and an empty secret field reading empty rather than `[REDACTED]`. Merged with the
 * line above, both together: 267,263 B; ceiling 268,263.
 */
/*
 * Set 2026-10-12 by the founder's decision, as a budget for about a year of work rather than the
 * measurement plus a sliver: it was re-raised dozens of times in a month, which made the check churn
 * instead of a signal. Measured 267,263 B (every page that loads the SDK pays this, so the year budget is the tightest: ~27%) at 81e046201. Review it once a year, not per change; a
 * sudden jump inside it is still worth a look in review.
 */
/*
 * Kept at 340,000 B on 2026-11-15, by the founder's wish for a limit that does not change per PR.
 * It had filled in five weeks. The published SDK measured 268,559 B (3.7.0), 290,388 B (3.8.0),
 * 337,732 B (3.9.0) and 339,980 B (3.10.0): the step into 3.9.0 is the move to zod 4 (#1880). The
 * fix was the zod, not the number (#2369): the SDK now reads `@reticlehq/core/page`, which names
 * only zod-free modules, and checks its two messages without zod. Measured 221,113 B, so the year
 * budget has its room back. "loads no zod on the way in" below keeps it that way.
 */
const MAX_FIRST_LOAD_BYTES = 340_000;
/*
 * Raised 248_300 -> 248_400 for rail slide impressions: `HudUseData` gained an optional `slide`
 * string, its shape checked in the daemon where it is counted, as control ids already are. The
 * impact snapshot's loose `coverage` record is in the same measurement.
 */
/*
 * Raised 248_200 -> 248_300 for the HUD's per-page time: `HudPanel` gained `flows` and `notes`, the
 * two pages that open inside the Agent Log. The enum is in the wire schema that validates every
 * `hud.used` event, so it loads with the page. Measured 248,212 on this commit. The notices schema
 * that landed beside it costs nothing here: it is on the lazy `@reticlehq/core/hud` subpath.
 */
/*
 * Raised a fifth time, 233_300 -> 233_400, for a route to be assertable in a SAVED flow. 57 B.
 *
 * `FlowExpect` had signal, net, console, element, text and state, and no route. Measured by driving
 * a real upstream app: a nav click asserted with `until: { kind: "route" }` returned
 * `verified: "yes"`, and the flow saved from that same drive graded `assertion-free` — "it claims
 * to verify a goal it cannot actually check". Both true at once, which is the defect. Navigation is
 * one of the commonest journeys there is, so every route-asserted drive persisted a flow that could
 * never go red.
 *
 * In the page because the in-page RECORDER compiles FlowFile-shaped objects, the same reason
 * `Flow.knownBugs` and the composition schema are here. Unlike those two, this one pays immediately:
 * it is the difference between a saved navigation that can fail and one that cannot.
 */
/*
 * Raised a fourth time, 232_900 -> 233_300, for grammar v2 — and this one has NOT paid for itself yet.
 *
 * The Flow document gained composition: `InvokeSchema`, `StepSchema` and a `FlowNameSchema` pattern,
 * so `steps` is a union rather than a list of actions. The in-page RECORDER compiles FlowFile-shaped
 * objects, which is what makes the schema genuinely reachable from the browser rather than dead
 * weight — the same reason `Flow.knownBugs` was admitted above. 306 B measured.
 *
 * What it buys TODAY: nothing a user can see. The recorder cannot yet close a sub-flow boundary, so
 * no composite can be authored from the page. What it buys once that lands is attribution: a drift
 * inside `onboarding/signup` reports THAT address instead of "step 34 of onboarding", which is the
 * whole reason composition is worth having. Written down as a debt rather than a benefit, because a
 * ceiling raised for a promise is the kind that gets raised again for the next promise.
 */
/*
 * Raised a third time, 232_800 -> 232_900, for 36 B that PAY FOR THEMSELVES on the first navigation.
 *
 * `appeared` reports the text an action put on the page, and an added node's `textContent` flattens
 * its whole subtree with no separators — so a navigation that swapped a view returned the new
 * screen run together into one string. Measured on a real drive against bench-app, clicking a nav
 * item: `"Compose | generate a release note | DraftRelease note generatorTitle · commits on
 * blurWhat shipped?GenerateOutputYour generated note appears here."` — 146 B, 36 tokens, on every
 * navigation verdict, with the fragment boundaries lost ("DraftRelease", "blurWhat") so it is not
 * even readable as a list. A container with more than three descendant elements is now treated as
 * a render rather than a message.
 *
 * The trade is 36 B ONCE per page load against ~36 tokens per navigation verdict, and the threshold
 * is generous on purpose: a message with emphasis, a link and an icon inside it still reports. The
 * two keep-cases were written before the cut and passed throughout, which is what says this bought
 * route and not evidence — a dropped view is still described properly by `reticle_snapshot`, which
 * is what a reader wanted for a new screen anyway.
 */
/*
 * Raised a second time, 232_700 -> 232_800, for a different reason than the first.
 *
 * `Flow.knownBugs` landed on the flow schema, and the in-page RECORDER compiles FlowFile-shaped
 * objects, so the schema is genuinely reachable from the browser rather than dead weight: 31 B.
 *
 * What it buys: a flow can carry the bugs it is known to expose, so a suite red for a filed reason
 * is not re-investigated and does not get quarantined — which would stop it watching the rest of the
 * journey it covers. The note names the assertions it was written against and reports itself STALE
 * when they change, because an old excuse attached to a new break reads as "known issue" and nobody
 * looks again.
 *
 * Checked before raising: `shouldRetry` and `staleKnownBugs` are NOT referenced by the SDK, so this
 * is the schema and not suite logic leaking into every page load.
 */
/*
 * Raised once, 232_500 -> 232_700, with the measurement that bought it.
 *
 * Occlusion stopped being a single centre-point hit test. It now samples five points and requires a
 * MAJORITY of them to be blocked by the same element, and it reads the whole stack at each point so
 * chrome above the occluder cannot hide it. That is ~77 B more than the one-liner it replaced.
 *
 * What the 77 B buys, MEASURED on this repo's detection suite: `occluded`, `nav-deployments-occluded`
 * and `cmdk-occluded` went from missed to caught, taking the run from 84/88 to **86 of 86 catchable
 * with 0 false positives** — the ceiling, since the remaining two are traps that a correct tool must
 * NOT flag. The clean variants all still read not-caught, which is the half that matters: any-point
 * sampling would have fired on a clipped corner and bought detection with false alarms.
 *
 * Two bugs a page load is a trade worth making; it is recorded here so the next raise has to make
 * its own case rather than inheriting this one.
 */
/**
 * Raised again, 231,000 to 232,500, when the previous release merged into this branch. Measured
 * 231,715,
 * attributed from the same metafile rather than guessed at:
 *
 *   adapters/realm/browser   126,941 -> 127,400   +459   the previous release's SDK work
 *   core                  31,745 ->  32,508   +763   see below
 *   open-verification 8,352 ->   8,658   +306   the `measure` predicate's schema
 *   zod                   59,536 unchanged
 *
 * **328 B of core's growth is a server-only helper on every page load.** `global-press` answers
 * whether a key press is a document key, and it is used by `act-preflight` and `act-target` and
 * by nothing in the browser. It reaches a page because it is exported from core's ROOT barrel,
 * which is the same shape as `verification-run` two entries below: the browser pays for a thing
 * only the daemon reads.
 *
 * Not fixed here, and the reason is narrow. Removing the export breaks the server's import,
 * because core publishes `.`, `./telemetry` and `./artifacts` and nothing else, so the server
 * has no other way to reach it. Giving it one is a change to a published package's exports, and
 * a merge of fifty-eight commits is the wrong place to make a public-surface decision.
 *
 * Both costs now point at the same fix: a `core` subpath for the things a page never reads.
 * `verification-run` is 3,635 B, the protocol behind it 8,352 B, and this is 328 B. Together
 * that is about 12.3 KB of every page load, spent on a run artifact, a specification and a
 * keyboard helper, none of which a browser uses.
 */
/**
 * Raised from 230,000 on 2026-09-11, with the reason the comment above asks for.
 *
 * Measured 230,149 B -- 149 B over, and the ceiling had almost no headroom left. Raised by
 * 1,000 B rather than to the measurement, so an ordinary change does not fail on rounding.
 *
 * The cause, attributed from the same metafile rather than guessed at: `core/index.js`
 * re-exports `verdict/verification-run`, and this release gave it an import of
 * `open-verification`, because a run artifact now carries a `SubjectRef`. That one import
 * is of the protocol's barrel, and the barrel re-exports the whole vocabulary -- every one of
 * which builds a zod schema at module scope, so none of it can be shaken out. Ten protocol
 * files, 8,352 B minified, arrive on every page load to give one schema to one field.
 *
 * What does NOT arrive is worth writing down, because the first draft of this comment claimed
 * it did: `realm/registry` is not in the first load at all, and neither is the adjudicator nor
 * the reference realm. Those are functions and classes with no module-scope side effects, so
 * esbuild drops them. Only the schemas survive. A protocol addition costs a page load exactly
 * when it is a schema, and nothing when it is a rule.
 *
 * **The structural fix is not this.** `core` already has the pattern: `./telemetry` and
 * `./artifacts` are subpath entry points precisely so the barrel does not drag everything in.
 * Moving `verification-run` behind one would take back its own 3,635 B and the protocol's
 * 8,352 B with it -- about 12 KB, well below 230,000 -- and stop the next schema arriving on
 * every page load. That is a public-surface change to `@reticlehq/core` and wants deciding
 * rather than doing under a size guard.
 *
 * For scale, the largest single line item in the first load is neither: zod itself is 59,536 B,
 * and it has been there since long before the protocol existed.
 */
/**
 * What is left is the handful of small leaf files a page names on the way in. See log-kinds.ts.
 *
 * Lowered 5,000 -> 2,000 on 2026-09-11. Measured 1,023, so the old ceiling carried nearly five
 * times the actual figure in slack, and slack is what a creep hides in: this number exists to
 * catch a single constant dragging the panel's stylesheet into the first load, and it would
 * have let four times the current total arrive before saying anything. The sibling ceiling in
 * `package-quality.yml` had the same shape and let the package grow 19% unremarked.
 *
 * 2,000 leaves about 1KB, which is room for another small leaf file and not room for a
 * stylesheet.
 */
const MAX_PANEL_BYTES_IN_FIRST_LOAD = 2_000;

/**
 * Where the in-page panel's source lives, as a path substring.
 *
 * Named once because two accumulators read it and a rename must move both together — the whole point
 * of the companion assertion is that a rename can no longer pass silently.
 */
const PANEL_DIR = '/presenter/';

/**
 * The recorder installs only when a page connects with `recorder: true`. Every other page used to
 * download it on load anyway (about 7.5 KB with its styles), for a feature it never turns on.
 */
const RECORDER_DIR = '/recorder/';
/**
 * zod, wherever the bundler put it. The move to zod 4 (#1880) put about 100 KB of it on every page
 * load, 47 KB more than zod 3, and nothing said so until the ceiling was full (#2369). The page
 * needs none of it to start: the two messages it reads on the way in have hand-written checks
 * (`core/src/wire/page-parse.ts`). zod stays in the chunks a page fetches later.
 */
const ZOD_DIR = '/node_modules/zod/';

/**
 * The panel is tens of KB wherever it sits, so this floor is far below the truth and far above zero.
 * It exists to separate "almost none of the panel loads eagerly" — the thing being asserted — from
 * "PANEL_DIR matches nothing any more", which produces the identical 0 and the identical green tick.
 * CLAUDE.md names this file as a past false green for the adjacent reason: it asserted that a
 * bundler was FOUND rather than that the number meant anything.
 */
const MIN_PANEL_BYTES_SOMEWHERE = 20_000;

interface Chunk {
  readonly bytes: number;
  readonly imports?: readonly { readonly path: string; readonly kind: string }[];
  readonly inputs?: Readonly<Record<string, { readonly bytesInOutput: number }>>;
  readonly entryPoint?: string;
}

/**
 * Bundle the entry and report what a first load costs, and how much of that is the panel.
 *
 * Through esbuild's own API rather than its binary. Finding the binary used to mean globbing
 * `node_modules/.pnpm/esbuild@*` through `bash`, and on Windows that glob FINDS a file it cannot
 * run: the POSIX install swaps `bin/esbuild` for the native executable, the Windows one leaves a
 * Node shim there and puts the real `.exe` in `@esbuild/win32-x64`. So the path existed, the
 * check below reported a bundler, and the spawn died `ENOENT` on every Windows run.
 */
function firstLoad(): {
  bytes: number;
  zodBytes: number;
  zodBytesAnywhere: number;
  panelBytes: number;
  panelBytesAnywhere: number;
  deferredBytes: number;
  recorderBytes: number;
  recorderBytesAnywhere: number;
} {
  const meta = buildSync({
    entryPoints: [DIST_ENTRY],
    bundle: true,
    format: 'esm',
    splitting: true,
    minify: true,
    outdir: 'first-load', // splitting needs one; nothing is written
    write: false,
    logLevel: 'error',
    metafile: true,
  }).metafile;
  const chunks = meta.outputs as Record<string, Chunk>;
  // By name, not the first chunk with an entry point: esbuild gives each dynamically imported file one
  // too, and their order changes. `paste.js` (#2285) put `tour.js` first, so this measured the tour.
  const entry =
    Object.keys(chunks).find((name) => true === chunks[name]?.entryPoint?.endsWith(ENTRY_SUFFIX)) ??
    '';

  // Only the imports that happen on the way in. A dynamic import is by definition not one of those.
  const onTheWayIn = new Set<string>();
  const walk = (name: string): void => {
    if (onTheWayIn.has(name)) {
      return;
    }
    onTheWayIn.add(name);
    for (const dependency of chunks[name]?.imports ?? []) {
      if ('dynamic-import' !== dependency.kind) {
        walk(dependency.path);
      }
    }
  };
  walk(entry);

  let bytes = 0;
  let zodBytes = 0;
  let panelBytes = 0;
  let recorderBytes = 0;
  for (const name of onTheWayIn) {
    bytes += chunks[name]?.bytes ?? 0;
    for (const [source, piece] of Object.entries(chunks[name]?.inputs ?? {})) {
      if (source.includes(PANEL_DIR)) {
        panelBytes += piece.bytesInOutput;
      }
      if (source.includes(ZOD_DIR)) {
        zodBytes += piece.bytesInOutput;
      }
      if (source.includes(RECORDER_DIR)) {
        recorderBytes += piece.bytesInOutput;
      }
    }
  }
  let deferredBytes = 0;
  // The panel wherever it landed, first-load or not. `panelBytes` alone cannot tell "almost none of
  // the panel loads eagerly" from "the substring stopped matching", and 0 is the passing answer to
  // both — see the companion assertion below.
  let panelBytesAnywhere = 0;
  let recorderBytesAnywhere = 0;
  let zodBytesAnywhere = 0;
  for (const [name, chunk] of Object.entries(chunks)) {
    if (!onTheWayIn.has(name) && name.endsWith('.js')) {
      deferredBytes += chunk.bytes;
    }
    for (const [source, piece] of Object.entries(chunk.inputs ?? {})) {
      if (source.includes(PANEL_DIR)) {
        panelBytesAnywhere += piece.bytesInOutput;
      }
      if (source.includes(RECORDER_DIR)) {
        recorderBytesAnywhere += piece.bytesInOutput;
      }
      if (source.includes(ZOD_DIR)) {
        zodBytesAnywhere += piece.bytesInOutput;
      }
    }
  }
  return {
    bytes,
    zodBytes,
    zodBytesAnywhere,
    panelBytes,
    panelBytesAnywhere,
    deferredBytes,
    recorderBytes,
    recorderBytesAnywhere,
  };
}

describe('what a page downloads just for loading the SDK', () => {
  it('there is a build to measure, and a bundler that really bundled it', () => {
    // Without this the whole check passes on a missing build, reporting a first load of zero --
    // which reads as spectacular good news.
    expect(existsSync(DIST_ENTRY), `${DIST_ENTRY} is missing — run pnpm build`).toBe(true);
    expect(
      firstLoad().bytes,
      'the bundler produced nothing, so nothing below measured anything',
    ).toBeGreaterThan(0);
  });

  it('really does defer something, so the numbers below are not a bundle that never split', () => {
    // If splitting silently stopped working, everything would land in the first load and the two
    // ceilings would be the only thing standing between that and a green run. This says out loud
    // that some of the package is genuinely fetched later.
    expect(firstLoad().deferredBytes).toBeGreaterThan(50_000);
  });

  it(`costs at most ${String(MAX_FIRST_LOAD_BYTES)} bytes on the way in`, () => {
    const { bytes } = firstLoad();
    expect(
      bytes,
      `a page now downloads ${String(bytes)} B just for loading the SDK. Every developer pays this ` +
        'on every page load, including the ones where no agent ever connects. Either find what ' +
        'grew, or raise this ceiling here with the reason.',
    ).toBeLessThanOrEqual(MAX_FIRST_LOAD_BYTES);
  });

  it('loads no zod on the way in', () => {
    const { zodBytes, zodBytesAnywhere } = firstLoad();
    // Not vacuous: the deferred chunks still parse with zod, so a path that stopped matching would
    // read 0 here too, and this says it does not.
    expect(
      zodBytesAnywhere,
      `no ${ZOD_DIR} bytes at all: the zod path stopped matching`,
    ).toBeGreaterThan(0);
    expect(
      zodBytes,
      `${String(zodBytes)} B of zod loads with the SDK. A schema on the way in brings most of zod: ` +
        'one classic schema is about 85 KB, and zod mini beside a classic schema in a later chunk ' +
        "brings zod's whole core. Read what the page needs on the way in without zod, and keep a " +
        'module that builds schemas out of every barrel the first load imports.',
    ).toBe(0);
  });

  it('keeps almost none of the in-page panel in that first load', () => {
    const { panelBytes, panelBytesAnywhere } = firstLoad();
    // Asserted FIRST: if the panel cannot be found at all, the ceiling below is being cleared by a
    // measurement of nothing, and every later reader is told the panel is lean when it is missing.
    expect(
      panelBytesAnywhere,
      `only ${String(panelBytesAnywhere)} B of panel source was found in the bundle at all. ` +
        `This check keys on the path substring ${PANEL_DIR}; if that directory was renamed or ` +
        'moved, both counters read 0 and the ceiling below passes over a measurement of nothing.',
    ).toBeGreaterThan(MIN_PANEL_BYTES_SOMEWHERE);
    expect(
      panelBytes,
      `${String(panelBytes)} B of the panel is downloaded before anybody asks for it. This creeps ` +
        'back one constant at a time: naming a single value that lives beside the panel pulls in ' +
        'everything that value’s file imports. Put the value in a leaf file of its own instead, ' +
        'the way log-kinds.ts and layers.ts do.',
    ).toBeLessThanOrEqual(MAX_PANEL_BYTES_IN_FIRST_LOAD);
  });

  it('loads the recorder only for a page that asks to record', () => {
    const { recorderBytes, recorderBytesAnywhere } = firstLoad();
    // Found somewhere first, so a renamed directory cannot pass by measuring nothing.
    expect(recorderBytesAnywhere, `no source under ${RECORDER_DIR} in the bundle`).toBeGreaterThan(
      0,
    );
    expect(
      recorderBytes,
      `${String(recorderBytes)} B of the recorder is downloaded on load by every page, although it ` +
        'installs only with `connect({ recorder: true })`. Keep it behind its dynamic import.',
    ).toBe(0);
  });
});
