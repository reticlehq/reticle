import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { REPO_ROOT } from '@/machine/repo-root.js';

/**
 * Why a guard that reads `git ls-files` can disagree with the editor in front of you.
 *
 * It cost a blocked commit and a wrong diagnosis: `verify` passed on an untracked new file,
 * `git add` made it tracked, and the identical test then failed in the hook. I blamed turbo's
 * cache, started widening its inputs, and measured three cases that all invalidated correctly
 * before noticing the real cause. The message says it now so nobody repeats that.
 */
const STAGED_NOTE =
  'A new file is invisible here until it is STAGED: this counts what git tracks, so `pnpm verify` before `git add` and the pre-commit hook after it are asking about two different trees. If you just created or deleted one, stage it and run this again.\n\n';

/**
 * How many source files sit loose in one directory, recorded so it cannot creep.
 *
 * A directory with forty files in it is not a design; it is what happens when nobody was
 * counting. This sweep took `surface/tools` from 160 to 32, `features/flows` from 35 to 24 and
 * `command/daemon` from 15 to 7, one verified extraction at a time — and every one of those
 * numbers can drift straight back, one file per commit, with no gate anywhere noticing.
 *
 * Nothing else here measures this. The reach guards count DIRECTORIES and the pairs between
 * them, which says how tangled the package is and nothing at all about how much is piled inside
 * any one of them. A file added flat to a big directory changes no reach, breaks no pair, and
 * is invisible to every check in the repository.
 *
 * So the over-ten directories are listed with their counts, by equality. Growing one is not
 * forbidden — it is a thing to do deliberately, in a commit that says the number went up and
 * why. Shrinking one is the work this list exists to protect, and lowering the number in the
 * same commit is what locks the gain in, exactly as the mutual-pair counts do.
 *
 * Test files are excluded, as everywhere else in this family of guards, because a directory
 * with ten sources and ten tests beside them is not the problem being described.
 */

/** The line the sweep was run against. Ten is the user's number, not a derived one. */
const FLAT_FILE_LIMIT = 10;

/**
 * Measured 2026-09-11, at the end of a sweep of twenty-seven verified extractions.
 *
 * Three entries will not come down by the rule that produced the rest, and say so here rather
 * than looking like neglect:
 *
 *   server/src/telemetry            another agent owns these files; not mine to move.
 *   engine/src/question/predicate   a wildcard export subpath. The FILENAMES are published API
 *   engine/src/evidence             and moving one is a breaking change — see
 *                                   public-subpaths-are-pinned.test.ts.
 */
const OVER_THE_LINE: Readonly<Record<string, number>> = {
  // +1: connect-args.ts, split out of index.ts (988 lines, against the 1000 cap) with the body cap.
  // +1: stamping.ts, which module ids get a source stamp and the per-file @reticle-ignore opt-out.
  // The grouping this directory still wants is a `stamping/` subdirectory beside svelte-source.ts.
  // +1: pre-attach-errors.ts, the inline error buffer, split out of index.ts at the 1000-line cap
  // (#1540).
  'adapters/build/vite/src': 15,
  // 13 with `render-page.ts`, the in-page step screenshot. It has to be its own module: the command
  // registry imports it lazily, so a page downloads the renderer only when a picture is first drawn.
  // +1: stable-selector.ts, split out of query.ts when that file crossed the 1000-line cap (#1147).
  // +1: text-match.ts, the text rules split out of query.ts at the 1000-line cap (#1782).
  // +1: layout-audit.ts, the snapshot's opt-in audit. Not `dom/audit/`: it reads dom's a11y and refs
  // and snapshot reads it, so a subdirectory would be two directories that need each other.
  // +1: visibility.ts, the visibility checks split out of a11y.ts at the 1000-line cap (#1662).
  // +1: query-finders.ts, the finder for each query field, split out of query.ts at the 1000-line cap (#1662).
  // +1: scope-roots.ts, scope resolution split out of query.ts at the 1000-line cap, when a scope
  // started to resolve to every element it matches (#1663).
  // +1: insert-text.ts, the `insertText` action's whole path behind a dynamic import. The rich-text
  // edit is most of that action's code, and a page that never inserts text should not download it.
  // +1: upload-input.ts, the upload resolution split out of actions.ts at the max-lines cap (#1633).
  // +1: paste.ts, the `paste` action's whole path behind a dynamic import, for the same reason as
  // insert-text.ts: a page that never pastes should not download it (#2285).
  // +1: drag-args.ts, the argument readers split out of actions.ts at the max-lines cap (#1837).
  'adapters/realm/browser/src/actions': 15,
  // 21 with trusted-html.ts: Reticle's page UI writes HTML through it, so a page that requires
  // Trusted Types (Slack) still mounts the UI. Beside the other DOM helpers it is a sibling of.
  // +1: screen-redaction.ts, the blur a recorded run puts on private elements; it reads the DOM
  // with the same isSensitiveField rule as a11y.ts beside it.
  // +1: project-attrs.ts, the attribute projection split out of query.ts at the max-lines cap (#2295).
  'adapters/realm/browser/src/dom': 24,
  // +1: error-repeats.ts, the limiter every uncaught-error path in console.ts goes through (#986).
  // +1: body-fingerprint.ts, the salted fingerprint of a text request body, which is how
  // duplicate-request tells two writes to one endpoint apart (#1521).
  'adapters/realm/browser/src/observers': 28,
  // 17 since the HUD's position primitives left `presenter-drag.ts` for their own leaf: the drag
  // gesture re-syncs the dock layout, and the dock layout reads the HUD's position, so the two files
  // needed each other over primitives that belong to neither.
  // 18 with `presenter-account.ts`: whether this machine is signed in, said the same way by every
  // panel that shows it. One builder rather than the same rule copied into three panels — and the
  // rule is load-bearing, because absent account state means UNKNOWN and a panel that read it as
  // signed-out would ask a paying user to sign in every time they opened one.
  // 19 with `presenter-account-styles.ts`, which is the other half of that same consolidation: the
  // account control used to be styled three times, once per panel, and the copies had drifted to
  // different gaps and avatar sizes. Raised rather than grouped because this directory already pairs
  // a component with its stylesheet — settings, report and shell all do — so the file sits where the
  // convention puts it, and moving one pair out would be the inconsistent choice.
  // 20 with `presenter-offer.ts`, the one thing this HUD advertises: the card, its copy, the rules
  // that keep it from nagging, and its stylesheet, in one file. Raised rather than grouped for the
  // same reason as the line above -- it is a presenter surface beside every other presenter surface,
  // and a `promo/` directory holding exactly one file would be a category invented for a single member.
  // 20 since `hud-telemetry.ts`: the one listener that names every HUD press. It reads the presenter's
  // own root attributes and every surface's controls, so it sits with the surfaces it watches.
  // 24 with `presenter-plan.ts`, the Harness plan board on the Agent Log: one surface, with its own
  // stylesheet, beside the others.
  // 27 with `presenter-agent-link.ts` (the coding agent's status line), `presenter-harness-row.ts`
  // (the Harness row and page) and `presenter-personas.ts` (who Run Harness acts as): three surfaces.
  'adapters/realm/browser/src/presenter': 31,
  // Newly over the line at 11, with `presenter-safe-html.ts`. It crossed because two SECURITY
  // helpers left `presenter-report.ts` when the account capsule became their second caller: HTML
  // escaping, and the dashboard-url scheme check that exists because `javascript:` once produced a
  // link running code inside the developer's own app. A security rule living in two files gets
  // fixed in one of them, so the duplicate was not an option.
  // 12 with `log-memory.ts`: the Agent Log's rows kept across the reloads a replay causes, beside
  // the log they belong to.
  // 13 with `presenter-morph.ts`: repainting a HUD region without destroying its controls, shared by
  // the Harness rows and the account control, which each blinked on every push.
  'adapters/realm/browser/src/presenter/chrome': 13,
  /*
   * 12 because `verdict-attribution.ts` earns its own module, and the reason is measured rather than
   * tidy: folded into `verified-constants.ts` it added 687 B to what EVERY page downloads just for
   * loading the SDK, which `first-load-size` caught. The browser never needs to know whose problem
   * an unproved verdict is — that is read where a verdict is emitted — so a separate module lets the
   * bundler drop it. Two guards pulling opposite ways, and the one about a cost every developer pays
   * on every page load wins over the one about how many files sit in a directory.
   *
   * 15 since `predicate-tree.ts`, and it is the same trade a second time. A step's `expect` became a
   * `Predicate`, so replay has to read INSIDE the tree — drop the element clause a healed locator
   * would fake, ask whether a state is asserted — and the reader for that was living in
   * `server/src/language/flows`. The `directory-reach` guard refused it there the moment `journal`
   * needed it too, and its own advice ("most reaches were a file filed somewhere odd") was right:
   * a shallow walk over the contract's own type belongs beside the contract. Moving it here took a
   * cross-layer reach out of the server and left the file count as the only cost.
   *
   * 18 with `disparity.ts` (the agent and Harness verdicts on one goal, compared) and
   * `instrumentation-coverage.ts` (how much of an app Reticle sees): verdict facts the HUD,
   * `doctor` and the platform all read.
   *
   * 19 with `check-sentence.ts`: a recorded check as a person's sentence. It sits beside the
   * predicate it reads, and the platform can build the same sentence from the contract.
   */
  // 20 with `run-report.ts`: the schema of the end-of-run report, beside `Verified`, which it uses.
  // 21 with `step-screenshot.ts`: a constant the SDK reads, split from `verification-run.ts`, where
  // a module that builds zod schemas put most of zod on every page's first load (#2369).
  'core/src/verdict': 21,
  // 17 since `hold.ts`: `clampHoldMs` is the bound BOTH input paths clamp `holdMs` with, so it
  // belongs to the contract rather than to either caller. The reason it is a file of its own rather
  // than a line in `global-press.ts` is the one recorded below: `core/src/wire`'s filenames are
  // published API, and a page that only presses a key should not pull in the reader for a list of
  // them. Recorded rather than grouped, by the same rule as the note underneath.
  // 19 with `next-step.ts`: a coded refusal's `next` steps and the connect command, which the error
  // envelope carries to the agent. It needs `ReticleTool`, and `wire/constants` may not reach up
  // into `wire` (the directory-reach guard refused it there).
  // 22 with `page-parse.ts` (the command and element query a page reads, checked without zod) and
  // `coverage-marker.ts` (constants split from `platform-link.ts`): a module that builds zod schemas put most of zod on every page's first load (#2369).
  'core/src/wire': 22,
  // 11 with `match-args.ts`: the arguments of the `match` command that only a verdict sets
  // (`fullText`). It is one small group with a reader on each side of the wire, and nothing else in
  // `constants.ts` depends on it, so that file is the wrong place for it. Recorded rather than
  // grouped: every file here is a flat set of wire constants, and this one has no sibling to join.
  // 12 with `animation-command.ts`: the `reticle_animations` target argument lives outside
  // `constants.ts`, because that file is already the monorepo's broad wire vocabulary. The split is
  // deliberate even though it makes this shallow directory cross the line.
  // 13 with `determinism.ts`: the names a deterministic lease shares with the SDK in its page.
  // 14 with `console-event.ts`: the console payload fields and the pre-attach error buffer's global,
  // split out of `constants.ts` at its 1000-line cap (#1540).
  // 15 with `dialog-consent.ts` (#2167): which `confirmDangerous` answers a `confirm()` yes, read by
  // the SDK and by a leased tab. `constants.ts` is at the 1000-line cap.
  // 16 with `window-arrangement.ts`: the arrangements of the `window` action, split out of
  // `constants.ts` at the same cap.
  // 17 with `render-stats.ts`: the fields of the React adapter's render store that replay reads
  // (#1654). `constants.ts` is at the line cap, and this group has no sibling to join.
  // 18 with `navigate-history.ts`: the Back/Forward direction and the `history` command's refusals,
  // kept out of `constants.ts` for the same cap. The SDK reads it on first load, so it has no zod
  // (#1844).
  // 19 with `action-type.ts`: `ActionType`, moved out of `constants.ts` at its 1000-line cap when
  // `paste` was added. `constants.ts` re-exports it, so no import changed (#2285).
  // 20 with `paste.ts`: the `paste` arguments and refusals. The SDK reads them, so they have no zod.
  // `PasteArgsSchema` in `wire/messages.ts` is the zod side, for the server (#2285).
  'core/src/wire/constants': 20,
  // 16 since `snapshot-tree.ts`. The snapshot tree is a format the BROWSER writes and several
  // things on the Node side read back, and its parser was living beside the MCP tool handlers — so
  // every other reader imported from the tool surface to parse a string the tool surface does not
  // own, and the directory-reach guard refused the second layer that needed it. Moving it here put
  // it with the other wire formats and took a cross-layer reach OUT of `features/crawl` as well.
  //
  // 15 since the shared step-effect builder. Recorded rather than grouped: the note above explains
  // why this directory cannot come down by the usual rule — its FILENAMES are published API, so
  // moving one to tidy the count would be a breaking change for somebody outside this repository.
  /*
   * Crossed ten when `flow-step-tool.ts` was split out of `flow-types.ts`. Recorded rather than
   * grouped: the split is the POINT — those constants are imported by the browser SDK, and living
   * beside eleven zod schemas meant every page Reticle instruments loaded schemas it can never use.
   *
   * 13 since the replay language grew the two things a flow must say about ITSELF rather than about
   * a step: `step-effect.ts` (read / idempotent / commits) and `flow-composition.ts` (`canFollow`).
   * Both are LEAVES on purpose. `step-effect.ts` was born inside `flow-types.ts` and the SDK's
   * first-load guard caught it immediately: every instrumented page was paying for a constant it
   * can never use, because importing it dragged in eleven zod schemas. Moving it here bought back
   * exactly one byte, which is how we learned the cost was the schema and not the constant -- but a
   * leaf the browser can import without the schemas is still the right shape, and the guard's
   * ceiling was raised with that reasoning written beside it.
   *
   * 17 with `drive-script.ts`, the Harness's plan language: an artifact the daemon and the platform
   * both read, so it lives with the other formats, behind the artifacts subpath the SDK never loads.
   */
  // 19 with `screenshot-upload.ts`, the body of the platform's screenshot endpoint. Here rather than
  // beside the run schema because only this subpath keeps it out of every page's first load.
  // 20 with `harness-map.ts`, the exploratory Harness's map of the app: read by the daemon and the
  // platform both, so it lives with the other formats behind the artifacts subpath.
  // 21 with `flow-results.ts`, the replay/suite/heal result envelopes split from `flow-types.ts` at
  // its line cap; re-exported from there, so nothing that imports flow types moved.
  // 22 with `impact-constants.ts`: two constants the SDK reads, split from `impact.ts`, where
  // a module that builds zod schemas put most of zod on every page's first load (#2369).
  'core/src/artifacts': 24,
  // 11 since `hud-entry.ts`, the `@reticlehq/core/hud` subpath. Entry points live at the package root
  // beside `tour-entry.ts` and `telemetry-entry.ts`, because package.json names them by path.
  // 12 with `telemetry-signals.ts`: the account, client, HUD, link and Harness-run vocabulary, beside
  // the telemetry contract it extends, so `telemetry.ts` stays under the line cap.
  // 13 with `telemetry-bug.ts`: the `bug_found` schema, split out when the accuracy and signal
  // changes together pushed `telemetry.ts` over the cap. Grouping the seven `telemetry-*.ts` files
  // into one directory is the next step if this grows again.
  // 14 with `activation-entry.ts`: the `./activation` subpath. A subpath entry sits at the root
  // beside `hud-entry.ts` and `tour-entry.ts`, so the page loader does not load the core barrel.
  // 16 with `page-entry.ts`, the `./page` subpath the SDK loads instead of the barrel, and
  // `browser-brand.ts`, a constant split from `telemetry-feedback.ts`: a module that builds zod schemas put most of zod on every page's first load (#2369).
  'core/src': 17,
  // 12 with `write-identity.ts` and `indistinguishable-writes.ts`: the identity of a write
  // and the pairs it cannot decide, split out of `contradiction-evidence.ts` and
  // `contradictions.ts` at their line caps when the salted body fingerprint landed (#1521).
  // 13 with `stalled-pagination.ts`, split out of `contradictions.ts` at the same cap when
  // the merge with main took that file past 1000 lines.
  'engine/src/disagreement': 13,
  // 19 with `state-bookkeeping.ts`: telling a query cache's own bookkeeping from a state change.
  // 20 with `superseded-checks.ts`: the one rule every fold of a run's checks applies.
  'engine/src/evidence': 20,
  // 18 since the last two cycles in this package were removed: `predicate-eval-kit.ts` (the result
  // type and the four comparisons the oracles are written in) and `predicate-session.ts` (what the
  // engine needs from a session). Both were reached back out of the modules that call their readers.
  // 19 with `body-key-fragment.ts`, the rule that a response-body needle found only inside a KEY
  // name grades inconclusive rather than pass. Raised on purpose rather than folded into
  // `predicate-eval.ts`: it is a pure rule with an incident behind it, and it is the kind of thing
  // that gets quietly re-broken when it lives inside the evaluator it constrains. This directory is
  // now the largest flat one in the package and is the next thing here worth grouping.
  // 22 with `name-near-miss.ts`, the clause that names the labels a role really carries when an
  // exact role+name predicate misses (#875). A sibling of `split-text-miss.ts` and
  // `testid-near-miss.ts` rather than folded into either: each of those is named for the field it
  // explains, and a filename here is published API (see public-subpaths-are-pinned.test.ts).
  // 23 with `net-blind-spots.ts`: what the net channel cannot see, split from `predicate-eval.ts` at
  // its line cap, and free of the core contract so the coupling ceiling does not move.
  // 24 with `truncated-body-advice.ts`: what to do about a truncated body, which now depends on the
  // page's SDK version (#2031), split from `predicate-eval.ts` at its line cap for the same reason.
  // 25 with `predicate-animation.ts`, split from `predicate.ts` so the live-animation snapshot
  // fallback can stay beside the other predicate evaluators without growing the dispatcher.
  'engine/src/question/predicate': 26,
  /*
   * Crossed ten when the fast-drive budget and a portable byte counter landed. The guard asks for
   * grouping rather than recording at this moment, and grouping is the wrong move HERE specifically:
   * `./window/*.js` is a published glob subpath, so every filename in this directory is an import
   * path somebody outside this repository may already have written, and moving one is a breaking
   * change dressed as tidying. Recorded on purpose; the grouping belongs in the same change that
   * revisits engine's public subpaths, not in a feature commit.
   */
  'engine/src/window': 11,
  // Crossed the line at 11 with `prettier-config.ts`: the Prettier-usage detection that `detect()`
  // needs, kept out of `patch/` to avoid a detect<->patch import cycle (#1560).
  'init/src/detect': 11,
  // vite-env-types.ts owns the type-only environment declaration emitted by the dev-module generator.
  // +1: nuxt-snippets.ts, split out of snippets.ts when it crossed the 1000-line cap.
  // +3: angular.ts, remix.ts and static-page.ts — one per stack `init` learned to wire, each beside
  // the patchers of its kind rather than folded into snippets.ts, which is near the cap already.
  // +1: python-snippets.ts, split from snippets.ts when the snippets started to read the token at
  // run time, because snippets.ts was near the cap.
  // +1: expo.ts, for the same reason as the stacks above: Expo is one more stack `init` wires.
  'init/src/patch': 22,
  // Crossed the line at 11 with `plan-angular.ts` and `plan-electron-vite.ts`, one per stack `init`
  // learned to wire, each beside the other per-framework builders. 12 with `plan-vite.ts`: the Vite
  // plugin and capabilities steps every Vite-based stack composes, split out of `plan-framework.ts`
  // when two merges took it to the edge of the 1000-line cap. Recorded rather than grouped, because
  // these files ARE the plan, and a `frameworks/` subdirectory would split one dispatch in two.
  // 13 with `plan-expo.ts`, Expo's builder, kept out of `plan-framework.ts` for the same cap.
  'init/src/plan': 13,
  // Crossed the line as the protocol grew the two things a subject must declare about ITSELF rather
  // than about what it can see: how it may be driven, and the state a suite starts from. Recorded
  // rather than grouped -- this directory IS the vocabulary, and splitting it would put nouns an
  // implementer reads together into two places.
  // 13 with `channel-id.ts`: the channel names and trust grades, split from `channel.ts`, where
  // a module that builds zod schemas put most of zod on every page's first load (#2369).
  'open-verification/src/vocabulary': 13,
  // 12 since `defaultRunId` moved out of `runner-port.ts` into its own leaf: `verification-sync`
  // wanted that one function and imported a module that pulls the whole flow-replay stack, closing a
  // cycle. Same trade as `language/flows` below — a cycle is paid for in files.
  // 13 with `resume.ts`: the block an agent gets back after a compaction, folded from the run records.
  // 14 with `run-ledger.ts`: what one agent run checked, saved and read, folded from the same records.
  'server/src/judgement/runs': 14,
  // 33 since `act-merged.ts`: `reticle_act` absorbing `reticle_act_sequence`, routed on the shape of
  // the call rather than on an `action` name because `act` already owns that parameter. It is its
  // own file rather than a branch inside `merge-tools.ts` for exactly that reason — it is the one
  // merge the plan machinery cannot express, and burying it there would hide why.
  // 34 since `live-call-text.ts`: rewriting advice so every tool it names is one the reader was
  // actually given. It sits HERE and not beside the briefing's `surface-vocabulary.ts` because it
  // runs at the MCP result boundary over every payload, not only the instructions -- which is the
  // gap that let three pieces of guidance route to a dispatch hatch the surface removes by name.
  // 35 since `inspect-tool.ts`: `reticle_inspect` left `tools.ts` when the refusal it owes a caller
  // who gives no ref -- and the explanation of why the merged surface cannot enforce that -- pushed
  // that file past the 1000-line cap. It is a tool module beside `act-tools.ts` and
  // `observe-tools.ts` rather than a new leaf, because one tool is not a grouping.
  // 36 since `gap-novelty.ts`: the per-session filter that says an instrumentation gap's remedy
  // once instead of on every call. It sits beside `act-tools.ts`/`observe-tools.ts` because BOTH
  // assemble responses that carry gaps, and it holds session-scoped state -- so it belongs at the
  // surface, not in the pure engine that computes the gaps. Recorded rather than grouped: one
  // filter is not a cluster, and `tools/act/` is for the act path specifically.
  // 37 since `harness-plan.ts`: what a drive is FOR, read out of `.reticle` before it starts —
  // every recorded journey with the consequence that must still hold, and the declared intent no
  // flow asserts. Recorded rather than grouped, and it belongs beside `harness-explore.ts` for the
  // reason the directory-reach guard insists on: `features/harness` is a SINK that imports nothing
  // from this package, so anything the drive needs to be HANDED has to be assembled out here.
  // 38 with `first-sentence.ts`, the one implementation of a summary that two surfaces had a copy
  // of -- and only one copy knew that `e.g.` does not end a sentence, so the tool catalogue cut
  // `reticle_session`'s MANDATORY handback out of its own summary. It sits beside the surfaces that
  // call it rather than in a `text/` directory holding one file.
  // 39 with `query-hint-schema.ts`: tools.ts is at its line cap, and the one hint field that
  // overflowed it is declared beside it rather than squeezed out of its own description.
  // 42 with `next-step.ts`: the one line every tool result carries about what to do next. It is
  // read where the envelope is assembled, in `invoke-tool.ts`, beside the other envelope sources.
  // 43 with `harness-script.ts`: the planned drive, split from `harness-explore.ts` at its line cap.
  // It binds the plan's ports to the tool surface, which is why it sits here and not in `script/`.
  // 46 with `lease-permissions.ts`: the `permissions` argument of `reticle_lease` acquire, its
  // notification read-back and its hint. lease-tools.ts sits near the line cap, so the argument is
  // declared beside it rather than inside it, as `query-hint-schema.ts` is beside tools.ts.
  // 47 with `lease-readiness.ts`: the checks a lease runs before it may say `ready: true` (does
  // the tab answer, is it visible), moved out of lease-tools.ts for the same line-cap reason.
  // 52 with `reticle-result.ts`: the block an agent ends with, beside `platform-moment.ts` whose
  // connect line it shares; `judgement/runs` was the other home and is at its own recorded count.
  // 51 with `harness-gate.ts`: whether a Harness drive may start, split from `harness-explore.ts` at
  // its line cap; every gate caller already sits in this directory.
  // 52 with `run-report.ts`: the end-of-run report, beside `reticle-result.ts` whose words it shares.
  // 53 with `map-tools.ts`: `reticle_map`, a tool definition like its neighbours. The fold it reads
  // with sits in `judgement/app-graph/` and imports no tool code, so the two never need each other.
  // +1: session-ports.ts, the suite and session ports split out of lease-tools.ts at the 1000-line cap (#1667).
  // 55 with `repeat-hint.ts`: the repeat streak `runTool` keeps. In `agent/` it reached into
  // `tools` and `faults`, and made `agent <-> tools` one more pair.
  // 56 with `act-command.ts` (#2009): the single ACT dispatch point, split out of act-tools.ts at
  // the 1000-line cap.
  // 57: `compare-tools.ts`, the `reticle_verify { action: "compare" }` member. Every tool
  // definition lives here beside its siblings (`explore-tools.ts`, `crawl-tools.ts`).
  // 59: `lease-coverage-tools.ts`, the `reticle_lease { action: "coverage" }` member, beside
  // `lease-tools.ts`, which is near the 1000-line cap; and `type-spelling.ts`, the fill spelling
  // mapped onto the type action (#2126).
  // 60: `lease-url-identity.ts`, the lease URL params, split out of lease-tools.ts at the 1000-line cap.
  // 61: `outside-project-sessions.ts`, the outside-project section of the session list.
  // tools.ts is at the line cap, so the section lives beside it (#2492).
  // 62 with `attach-tab-tool.ts`: the tool of the attach, beside the lease tools.
  // 63 with `realm-open.ts` (#2557): open and close a realm, beside attach-tab-tool.ts, which it reuses.
  'server/src/surface/tools': 68,
  // Crossed the line when a planned step gained its own `expect`: the grading rule and its test
  // joined the act cluster (preflight, target, retry, capsule). Recorded rather than grouped,
  // because this directory IS the grouping -- these files were split out of act-tools.ts when it
  // hit the line cap, and splitting them again would scatter one cohesive unit across two homes.
  /*
   * 12 because `already-true.ts` had to leave `act-tools.ts`, which sits ON the 1000-line cap, and
   * rule 6 says split before adding. The obvious home refused it: `act-preflight.ts` states its own
   * cohesion as "decidable without touching the page", and reading whether a consequence is already
   * true queries the page. Two guards in tension, and the line cap is the one whose rule is explicit
   * about what to do.
   */
  // +3: durable.ts, after-match.ts and proved-controls.ts, what act_and_wait does once its
  // predicate holds.
  // 17 with `unsettled-find.ts` (#1259): whether a zero-match find was read while the last act was
  // still landing. It reads the act's window through `settle-in-flight.ts`, which lives here, and
  // `read/` is a pure leaf the reach guard keeps from importing it.
  'server/src/surface/tools/act': 17,
  // 19 since `setup-mcp-cli.ts`: the terminal half of `reticle setup mcp`, which the one-line
  // installer runs before any project exists. It sits HERE and not in `setup/` because the reach
  // guard refused `command -> setup` and CLI handlers already live in this directory.
  'server/src/command/cli': 40, // + verify-storage-state.ts: --storage-state for verify --expect, kept out of cli-verify.ts (line cap); + cli-parse-grade.ts: `grade` steps and flags, beside cli-parse-compare.ts, split from cli-parse.ts near its line cap; + cli-parse-compare.ts: `compare` flags with `--state` and `--report`, split from cli-parse.ts near its line cap; two-builds/ made a mutual pair with cli; + verify-against.ts: `verify --against`, beside adhoc-verdict.ts whose lease and SSE caller it reuses; + verify-no-session.ts: the no-session message of verify, split from cli-verify.ts at its line cap; + doctor-repairs.ts: the repairs of `doctor --fix`, beside cli-doctor.ts; in doctor/ it gave that directory seven new reaches; + first-verdict.ts, first-verdict-node.ts: bare `reticle` in an unwired folder, beside try-command.ts and adhoc-verdict.ts whose lease and daemon it reuses; a subdirectory would be a mutual pair with cli; + first-use-checks.ts: the first-use warnings of init, setup and verify, beside the commands that print them; + open-navigate.ts: `open --navigate`, beside adhoc-verdict.ts as review asked; + cloud-link.ts: `reticle link`, split from cloud-cli.ts at its line cap; + known-regression.ts: the gate's read of the platform, off the library path; + try-command.ts, verify-results.ts, cli-usage.ts: commands and their output beside their siblings; a subdirectory gave each a new reach the reach guard refuses; + tutorial.ts: one sequence, two audiences, ending at a verdict; + report-command.ts, a command beside its siblings; + cli-parse-serve.ts: serve/mcp/_daemon flags, split from cli-parse.ts at its line cap; + ci-hint.ts: the CI line of gate, verify and affected, which reads the update manifest; `answers` may not reach `update`; + ensure-daemon.ts: the FOREIGN retry of `reticle open` (#2126), extracted from cli.ts with probes, pid and spawn injected
  // 17 since the installer's Node half: `setup-mcp.ts` (which agents are here, and merging into the
  // configs they already keep) and `setup-install.ts` (the three steps only the shell could time).
  // Both are pure — their telemetry reporter is INJECTED, because this directory does not own a
  // telemetry client and the reach guard was right to say so.
  // 15 since `drive-agent.ts` and `drive-plan.ts` left with the drive itself: onboarding stops at a
  // connected app, and the stage that proves a flow runs a model inside the daemon rather than
  // spawning a second agent CLI. Lowered in the same commit, which is what locks the gain in.
  // 17 with tauri-signing.ts: setup starts the dev server, and signs a Tauri build as it does.
  'server/src/command/setup': 20, // + mcp-launcher.ts: the installed bin that agent configs start, beside the setup code that writes them. + start-dev-server.ts: start a dev script and wait for a page, for bare `reticle`; beside node-effects.ts, whose supervised server it reuses. + agent-next-steps.ts: the next step per agent after setup-mcp.ts registers it
  // Crossed the line with `drive-url-stamp.ts`: the mark that tells a page Reticle opened it for
  // itself. Its own leaf because the SDK reads the same constant to decide not to show a human a
  // first-run tour over a page nobody is looking at -- a rule split across two packages is worth
  // one file that names it.
  // +1: js-coverage.ts, the browser engine's code coverage beside the other driven-page capabilities.
  // +1: download-capture.ts, the driven-page capture for server-sent downloads, beside network-detail.ts.
  // +1: page-capture.ts, the screenshot capture split out of real-input.ts at its 1,000-line cap.
  // +1: driven-page.ts, what `verify` reads from the driven page between flows (#2060). Split out
  // of real-input.ts at its 1,000-line cap.
  // +1: driven-page-loading.ts, whether the page the provider drives is still loading (#2155). Its
  // own file so that real-input.ts stays under its 1,000-line cap.
  'server/src/portal/input': 18,
  // 11 with `pool-lease.ts`: the lease types and the pool's limits, split out of browser-pool.ts at
  // the 1000-line cap (#1705).
  // 12 with `page-error-journal.ts` (#1966): the uncaught page errors the SDK is never installed in
  // time to see, buffered per lease and journaled into the session that connects for it.
  // 13 with `lease-page-error.ts` (#1966): the lease's listener install + release report, split out
  // of browser-pool.ts at the 1000-line cap, beside its test.
  // 15 with `determinism.ts`: the page script and step of a deterministic lease, set on its context.
  // 16 with `page-requests.ts` (#2155): the requests that a pool page or the page that `verify`
  // drives still has open. It says a page whose dev server compiles a dynamically imported module
  // is still loading.
  // 17 with `lease-dialogs.ts` (#2167): how a leased page answers its native dialogs, and the yes
  // a press with `confirmDangerous` gives one `confirm`. Split out of browser-pool.ts at the cap.
  // 18 with `attach-tab.ts`: a tab of the person's own browser joined over its debugging port.
  // Beside zero-install and context-permissions, which it uses, as the lease does.
  // 19 with `browser-slot.ts` (#2276): how a slot's browser is launched, let go and known broken.
  // Split out of browser-pool.ts at the cap.
  // 20 with `connect-failure.ts` (#1241): records failed loads of the app's Reticle connect module
  // before `goto`. Split out of browser-pool.ts at the 1000-line cap.
  // 21 with `pool-upload.ts` (#1556): native setInputFiles delivery on a leased page.
  'server/src/portal/pool': 21,
  // 22 since `session-verdict-facts.ts` was extracted (the count is source files, not tests): both
  // verdict-producing tools were threading the same session facts into `decideVerified` with the
  // same conditional-spread idiom, and a third fact would have been a third copy. Raised on
  // purpose — the facts a session contributes to a verdict belong beside the session, not
  // duplicated in two tool files. 23 for `serving-directory.ts`: which checkout's dev server served
  // a page is a fact about this machine's processes, and `session` is the directory already allowed
  // to read daemon state and port holders -- every other home needed two new reaches for it.
  // 25 with `command-payload.ts`: the command's wire JSON, moved out of `session.ts` (at its cap)
  // when it gained the mark that says the Harness sent it.
  // 29 with `agent-link.ts` (the HUD's coding-agent line), `narration-args.ts` (who a HUD narration
  // line is from), `zero-install-first-call.ts` (opening an unwired app on the first call) and
  // `recorded-gaps.ts` (the gaps a session's verdicts recorded): each reads the session it sits beside.
  'server/src/portal/session': 29,
  // 32 since two leaves were extracted out of `flow-replay.ts` to break the last runtime cycle in
  // this directory: `flow-replay-types.ts` (shapes two collaborators share) and `flow-anchor.ts`
  // (resolving a step's anchor). Breaking a cycle costs files — a module that sits UNDER two others
  // cannot also be one of them. Raised deliberately, and the grouping this directory still wants is
  // a `replay/` subdirectory for the nine files that cluster there, which is its own commit.
  // 33 since `learned-sources.ts`: it wraps the replay session and reads anchors the step runners
  // own, so filing it under `change/` made that directory and this one need each other.
  // 35 since `flow-journey.ts` (what makes two saved drives one journey: fingerprint, merge, route
  // claims) and `flow-author.ts` (who made a flow). Both are read by the store and by replay here,
  // and a subdirectory of their own would be a new reach for each of those. 34 once a dead flow
  // helper was deleted.
  // 35 with `flow-cross-step.ts`: the whole-span contradiction subtraction, moved out of
  // `flow-replay-run.ts` when the merged file crossed the 1000-line cap. It belongs in this
  // directory rather than a subdirectory because `flow-cross-step.test.ts` sits here too and the
  // pair is the whole rule.
  // 36 with `replay-from-hud.ts`: the ▶ replay a person starts from the HUD, moved out of
  // `server/src/index.ts` (at its cap) when it gained a progress push per step.
  // 37 with `flow-replayable.ts`: whether a saved flow can replay at all, read by the save, the
  // suite verdict and the suite selection, which all live here.
  // +1: flow-start-path.ts, replay's start-page arrival split out of flow-replay-run.ts at the 1000-line cap (#1705).
  // +1: flow-lease.ts, the leased-context helpers split out of flow-tools.ts at the 1000-line cap (#1705).
  // +1: flow-undecided.ts, the replay answers that decide nothing, split out of flow-replay.ts at the cap.
  // +1: start-page-loading.ts, which page tells replay that the page it opens is still loading:
  // the lease, or the tab that `verify` drives (#2155).
  // +1: flow-invoked.ts, the sub-flows a save reads, split out of flow-tools.ts at the 1000-line cap.
  // +1: flow-listing.ts, the namespaced listing split out at the 1000-line cap (#1834).
  'server/src/language/flows': 43,
  // 12 since `drive-flow.ts`: the rule that turns a session's ambient tape into a flow per journey,
  // and the gate that refuses to save one asserting nothing. It sits beside `session-end.ts` because
  // teardown is the only caller and the tape is data by then — the reach guard already refused the
  // alternative, which was for this file to live near the recorder and pull teardown into it.
  // 13 with `drive-run-flush.ts`, which publishes a session's run while the drive is still running.
  // It belongs beside `session-end.ts` for the same reason the line above gives: teardown owns the
  // final write of that artifact, and the flush is the same write on a different trigger. Putting it
  // near the event bus instead would pull the run store and the journal in behind it.
  // 14 with `self-observation.ts`: the rule that Reticle does not durably record the browser
  // fetching Reticle's own SDK. It is its own file because the predicate has to be a pure function
  // of the URL and testable without a journal -- both halves of a request/response pair must get the
  // same answer, or filtering one half leaves the other unpaired and the engine reports a request
  // that completed as one that hung.
  // 15 since `route-template.ts`: the key an envelope's statistics accumulate under. Its own file
  // rather than a helper inside `deviation-service`, because BOTH the service that writes the
  // envelope and the report that reads it must key on the identical value — a private copy on one
  // side is how the two would silently disagree, and a lookup that misses every envelope is exactly
  // the defect it was written to fix.
  'server/src/memory/journal': 16,
  // 11 when the artifact-address files landed: `project-for-root.ts`, `artifact-root-resolver.ts`
  // and the roster that pins them. Recorded rather than grouped, and the reason is the sibling
  // guard: the natural home for "which directory does this write to" is `project/dir`, whose whole
  // subject that is — but these four files ask the question with a ToolDeps, a discovered config
  // and a project store in hand, so moving them there would add `dir -> tools`, `dir -> config`,
  // `dir -> resolve` and `dir -> project`, turning a leaf directory into one that reaches for four
  // others. A flat file is cheaper than a new mutual pair. Group them when the address question
  // stops needing the caller's dependencies to answer it.
  'server/src/memory/project': 14,
  // 11 when `memory-scope.ts` landed: which project a shared-memory READ is about, on the wire and
  // in the response. Recorded rather than grouped, for the sibling reason above it. Its natural
  // group would be `cloud/memory/`, and a directory named `memory` beside `server/src/memory` is a
  // name collision the reach guard refuses outright; `cloud/scope/` would be a category invented
  // for one member. The file is the sibling of `cloud-sync.ts`'s path constants and belongs flat.
  // 14 with `sync-screenshots.ts`: a run's step screenshots, sent once the platform holds the run.
  // Its own file because `sync-cycle.ts` is near the line cap and this is a separate conversation
  // with a separate endpoint, which the cycle only calls.
  // 13 since `harness-offer.ts` left: the free-months offer ended on the platform.
  // 14: `background-sync.ts`, the daemon's gate on sending (sign-in, link, opt-outs).
  // 15 with `sync-describe.ts`: how a cycle reports itself, split out when per-flow sending took
  // `sync-cycle.ts` past the 1000-line cap. Flat for the same reason as `sync-screenshots.ts`.
  // 16: compare-and-set for flows is its own small rule (sync-flow-versions.ts), kept off the
  // sync cycle, which sits at the line cap.
  'server/src/memory/cloud': 17,
  // 35 since the setup funnel: `onboarding-funnel.ts` (the one emit chokepoint), `onboarding-firsts.ts`
  // (the first look / act / verdict of a run, which only the daemon can witness) and
  // `install-trace.ts` (draining what the installer could not report, because it ran before there
  // was a CLI). Three files rather than one: they answer at three different moments.
  // 37 since `hud-metrics.ts`, which rolls HUD use into the session summary beside the tool counts.
  // Its own file so the 700-line session aggregator did not grow a second concern.
  // 36 again when the drive-attribution counter went: the async context in `hooks/driven-by.ts`
  // already says which drive a call belongs to, per call, so a second module-wide copy was removed.
  // 40 with the product signals: `account-envelope.ts`, `agent-client.ts`, `hud-events.ts`,
  // `platform-linked.ts`, `harness-run.ts`. Flat on purpose: each reaches `getTelemetry`, and a
  // subdirectory of them would be a new directory needing `telemetry` and needed by it.
  // 42 with `telemetry-runtime.ts` (the runtime a verdict, a defect and feedback say, as a closed list)
  // and `report-bugs.ts` (`bug_found`, moved out of `invoke-tool.ts` at its line cap). Both reach
  // `getTelemetry` and the session metrics, as the files above do.
  'server/src/telemetry': 44,
  'spec-runner/src': 11,
  // 11 with `start-wiring.ts`: what `start` and `startDaemon` both assemble, split from `index.ts` at
  // its line cap. Beside the entry points it serves; anywhere else it would be a new reach.
  'server/src': 11,
};

/** Tracked, shipped, non-test TypeScript, grouped by the directory it sits in. */
function flatCounts(): Map<string, number> {
  const tracked = execFileSync('git', ['ls-files', '*.ts', '*.tsx'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .filter((path) => '' !== path);
  const counts = new Map<string, number>();
  for (const path of tracked) {
    // apps/ are local fixtures, plan/ is gitignored design notes, bench/ is the harness.
    if (/^(apps|plan|bench)\//.test(path)) {
      continue;
    }
    if (/\.(test|spec|bench)\.tsx?$/.test(path)) {
      continue;
    }
    const dir = dirname(path);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  return counts;
}

describe('how much sits loose in one directory', () => {
  it('finds source files at all, so a pass is not a pass over nothing', () => {
    // A listing that silently stopped resolving would report no directories over the line, and
    // the whole check would read as a clean bill of health.
    const counts = flatCounts();
    expect(counts.size).toBeGreaterThan(50);
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBeGreaterThan(500);
  });

  it(`records every directory holding more than ${String(FLAT_FILE_LIMIT)} source files`, () => {
    const found: Record<string, number> = {};
    for (const [dir, count] of [...flatCounts()].sort()) {
      if (count > FLAT_FILE_LIMIT) {
        found[dir] = count;
      }
    }
    expect(
      found,
      STAGED_NOTE +
        'the flat-file counts moved. A directory that grew: add the file somewhere it belongs, or ' +
        'raise the number here on purpose. A directory that shrank, or left the list: lower or ' +
        'remove it in the same commit, so the next person does not pay for the same tidying ' +
        'twice. A directory that APPEARED: it just crossed the line, which is the moment to ' +
        'group it rather than the moment to record it.',
    ).toEqual(OVER_THE_LINE);
  });
});
