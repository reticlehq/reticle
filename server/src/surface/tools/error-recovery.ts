/**
 * Actionable error recovery. Every tool error the agent hits should answer "what do I do next?", not
 * just "what went wrong". This pure mapping turns a known error message into a concrete recovery hint
 * the agent (or the human, via the agent) can act on — so the first 5 minutes never dead-end on a
 * cryptic "no session connected". Spliced onto the error envelope at the MCP boundary (mcp.ts).
 *
 * Conservative by design: an unrecognized error returns `undefined` (no invented advice). Matching is
 * on stable, human-authored substrings of the thrown messages (see session-manager.ts, the flow/
 * baseline stores). No clock, no IO — unit-testable in isolation.
 */

import {
  CodedRefusalSchema,
  PRODUCTION_REFUSAL_PREFIX,
  RefusalCode,
  RefusalDetail,
  RefusalReason,
  ReticleEnv,
  TRANSPORT_LIMITS,
  UNISSUED_REF_REFUSAL,
  type CodedRefusal,
} from '@reticlehq/core';
import { SELF_RECOVERING_MARKER } from '@/portal/session/no-session-diagnosis.js';
import {
  DESKTOP_TIMEOUT_LEAD,
  LEASED_TIMEOUT_LEAD,
} from '@/portal/session/timing/command-timeout.js';
import {
  MSG_HARNESS_DISABLED,
  MSG_HARNESS_UNCLAIMED,
  MSG_HARNESS_UNCONFIRMED,
  PlatformRefusalCode,
  RefusalLead,
} from '@/features/harness/platform/refusal.js';
import { BODY_CLAUSE_REFUSAL_OPENING } from '@reticlehq/engine/evidence/body-capture-remedy.js';
import {
  EMPTY_FIND_OPENING,
  ROLE_TEXT_FIND_OPENING,
  TARGET_FIELD_STRING_SUFFIX,
} from './read/query-shape.js';
export { targetFieldTypeRefusal } from './read/query-shape.js';
import { UNKNOWN_FLOW_OPENING } from '@/language/flows/suite-selection.js';
import {
  ARTIFACT_ROOT_ABSOLUTE_REFUSAL,
  ARTIFACT_ROOT_MISSING_REFUSAL,
} from '@/memory/project/root-claims.js';
import {
  CHROMIUM_PATH_REFUSAL_PREFIX,
  chromiumInstallCommand,
  bundledPlaywrightVersion,
} from '@/command/cli/doctor/browser/chromium-hint.js';
import { VERSION_SKEW_OPENING } from '@/command/version/version-skew.js';

/** Marks where an over-long message had its middle removed. Named so tests assert it by value. */
const ELISION = '… [elided] …';

/**
 * Bound a message before the agent ever sees it, keeping BOTH ends.
 *
 * Error messages interpolate caller-supplied values — a ref, a baseline name, a selector — and
 * nothing upstream bounds them, so a 100KB argument came back as a 100KB tool result. Capping here
 * rather than at each throw site is deliberate: this is the single funnel every tool error passes
 * through, so it also covers the tools nobody has written yet.
 *
 * The middle is what goes. Head-truncation would be simpler and wrong: the recovery table keys off
 * substrings that sit at the END of the message ("… no longer resolves to an element"), so cutting
 * the tail severs the part that makes an error recognizable and re-labels a known condition as a
 * possible Reticle defect.
 */
function capMessage(message: string): string {
  const max = TRANSPORT_LIMITS.MAX_ERROR_LENGTH;
  if (max >= message.length) {
    return message;
  }
  const keep = Math.floor((max - ELISION.length) / 2);
  return `${message.slice(0, keep)}${ELISION}${message.slice(message.length - keep)}`;
}

/**
 * A fixed phrase as a pattern for the table below, which matches on phrasing.
 *
 * The phrase comes from the module that throws it rather than being retyped here, and a constant is
 * still text: escaped so a future reword containing `(` or `?` cannot turn into a pattern that means
 * something else — or fails to compile at import time, taking the whole surface with it.
 */
function literally(phrase: string): RegExp {
  return new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/**
 * Messages that already spell out the exact retry, so any hint we add can only argue with them.
 *
 * The no-session diagnosis is one (it inspected the machine and named the cause). The native-input
 * refusal is another: it names the tool, the argument and the follow-up call to make instead — and
 * it was still collecting the defect ask, inviting a bug report about a refusal that had just told
 * the agent precisely what to do.
 */
const SELF_RECOVERING: readonly { readonly match: RegExp; readonly reason: RefusalReason }[] = [
  { match: literally(VERSION_SKEW_OPENING), reason: RefusalReason.UNSUPPORTED },
  { match: /cannot drive native input/i, reason: RefusalReason.UNSUPPORTED },
  // The unknown-session refusal now lists the live ids inline. Appending "call reticle_sessions for
  // the current ids" to a message that just named them contradicts the shorter path it offers, and
  // a contradicted instruction is how one agent came to retry a dead id twelve times.
  { match: /Connected right now:/i, reason: RefusalReason.NO_SESSION },
  // The body-clause pre-flight: nothing ran, no action was spent, and the message names the setting
  // to switch on — or says the page's SDK predates it, which is a limit and not a defect either. It
  // was collecting the defect ask on top of its own remedy, so the envelope contradicted itself and
  // asked for a bug report about somebody's connect() options.
  { match: literally(BODY_CLAUSE_REFUSAL_OPENING), reason: RefusalReason.UNSUPPORTED },
  // A find with nothing to find names the fields to pass; an unknown flow name lists the saved ones.
  // Both are the caller's to fix, and the defect ask on top told an agent to file a bug about them.
  { match: literally(EMPTY_FIND_OPENING), reason: RefusalReason.BAD_ARGS },
  // A role find with `text` names the field to pass instead (#2326).
  { match: literally(ROLE_TEXT_FIND_OPENING), reason: RefusalReason.BAD_ARGS },
  { match: literally(UNKNOWN_FLOW_OPENING), reason: RefusalReason.NO_MATCH },
  // A lease `root` naming no directory on disk — relative, or absent — is the caller's to fix, and
  // the message carries the exact path to pass instead. Both sat under the feedback ask, which
  // invited a bug report about a mistyped path (#2085).
  { match: literally(ARTIFACT_ROOT_ABSOLUTE_REFUSAL), reason: RefusalReason.BAD_ARGS },
  { match: literally(ARTIFACT_ROOT_MISSING_REFUSAL), reason: RefusalReason.BAD_ARGS },
];

/**
 * The refusal for a `ref` Reticle never minted — decided BEFORE every other rule, not by one inside
 * the table. The message echoes the caller's own string, and every pattern below matches on words:
 * a ref reading `Connected right now:` was read as a missing session, and one opening with the
 * Chromium-path prefix as browser configuration. The marker is Reticle's own wording, so testing it
 * first classifies the refusal by what it IS rather than by what the caller typed into it.
 */
function isUnissuedRefRefusal(message: string): boolean {
  return message.includes(UNISSUED_REF_REFUSAL);
}

/** A message that already carries its own concrete next action, so nothing should be appended. */
function isSelfRecovering(message: string): boolean {
  if (message.includes(SELF_RECOVERING_MARKER)) {
    return true;
  }
  return SELF_RECOVERING.some((rule) => rule.match.test(message));
}

/** The recovery hints, named so they are not free strings and can be asserted in tests. */
export const RECOVERY = {
  OWNER_LIMIT:
    'This is the person at the machine, not a defect: a limit they set (background-only in ' +
    '~/.reticle/computer.json, or Pause or Stop in the Reticle window), the screen is locked, or ' +
    'they are using the keyboard or the pointer now. Do not work around it. Tell the person at the machine what you ' +
    'were about to do, and wait for them.',
  NO_SESSION:
    "No app is connected to Reticle. If nothing is serving the app, start the project's own dev " +
    'script (from its package.json) in the BACKGROUND yourself and tell the human in one line that ' +
    'it is running and how to stop it — never a second server, never a guessed command, never kill ' +
    'anything. Then run `reticle status` to confirm a session appears. If the app IS running and no ' +
    'session shows, the SDK is not reaching the bridge — check @reticlehq/browser is loaded in the ' +
    'page and that both sides use the configured Reticle port.',
  MULTIPLE_SESSIONS:
    'Several tabs are connected. Call reticle_sessions to list them, then pass an explicit sessionId to ' +
    'target the one you mean.',
  UNKNOWN_SESSION:
    'That sessionId is not connected. Call reticle_sessions for the current ids and retry with a valid one.',
  THROTTLED:
    'The target tab is backgrounded/throttled, so actions may silently no-op. Ask the human to bring ' +
    'the tab to the front, or acquire a guaranteed scriptable context yourself with ' +
    '`reticle_run { tool: "reticle_lease", args: { action: "acquire", url } }` (a human can equivalently run ' +
    '`reticle drive <url>`).',
  MISSING_BASELINE:
    'That baseline does not exist yet. Call reticle_baseline { action: "list" } to see saved names, or ' +
    'reticle_baseline { action: "save", name } to capture one before diffing against it.',
  MISSING_RECORDING:
    // `recordingName`, not `name`. The hint said `name`, so an agent that followed it exactly got
    // InvalidParams — a recovery that fails is worse than none, because it spends the retry.
    'No recording by that name is in progress. Start one with ' +
    'reticle_record { action: "start", recordingName } before annotating, stopping, or saving it.',
  STALE_REF:
    'That ref is stale: refs are invalidated whenever the DOM re-renders, so any action that ' +
    'navigated, opened a modal, re-sorted a list or changed the page invalidates every ref taken ' +
    'before it. Reticle refuses here rather than clicking whatever now occupies that slot. Call ' +
    'reticle_query again for a fresh ref and retry the action — and prefer reticle_act_and_wait ' +
    '{ until } when an action changes the page, so the next ref is taken after it settles. On a ' +
    'page that keeps re-rendering (a dashboard that refetches), skip the ref and pass ' +
    '`target: { role, name }`, `{ label }` or `{ text }` instead: it is looked up in the same call ' +
    'as the action, which shrinks the window a re-render can invalidate it in, though a render ' +
    'landing between the lookup and the action can still refuse it — retry once if it does.',
  UNISSUED_REF:
    'The `ref` was not one Reticle handed out, so nothing was looked up and nothing was acted on. ' +
    'Refs are minted by reticle_snapshot / reticle_query and look like e12. To name an element by ' +
    'what it shows, pass `target` instead — { label }, { role, name }, { text } or { testid } — and ' +
    'it is found in the same call. This is an invalid call, not a Reticle defect: there is nothing ' +
    'to report.',
  STALE_REF_AFTER_EDIT:
    'That ref went stale because YOUR OWN EDIT landed: the dev server hot-updated the module named ' +
    'in the message above and the framework re-rendered, so the node the ref pointed at was ' +
    'replaced. Nothing is wrong with the app and nothing is wrong with Reticle — this is the ' +
    'build-and-verify loop working. Call reticle_query for a fresh ref and drive again, and treat ' +
    'anything you observed before the update as describing the previous version of the code.',
  INVALID_NAME:
    'That name is not a usable one. A flow, baseline or recording name must be a single safe path ' +
    'segment — letters, digits, dash and underscore only, starting with a letter or digit, at most ' +
    '64 characters. No slashes, no "..", no leading dot: the name becomes a filename under ' +
    '.reticle/, so anything that could escape that directory is refused. Retry with a slug like ' +
    '"checkout-happy-path". This is an invalid call, not a Reticle defect: there is nothing to report.',
  /**
   * The call was well-formed and the SELECTOR missed. Nothing about the arguments was wrong, so the
   * BAD_ARGUMENTS answer ("re-read that tool's parameters") sends the reader to the one place that
   * holds no answer — measured live on a `target: { testid }` that simply was not on the page yet.
   *
   * The error text already names the two moves that work, so this adds the fact the text cannot
   * carry: which of them to reach for, and that nothing was acted on.
   */
  TARGET_MISSED:
    'The call was valid — the selector matched nothing on the page RIGHT NOW, and nothing was ' +
    'acted on. If the message lists the nearest targets and one is the element you meant, retry ' +
    'with its ref. If not, take a reticle_snapshot to see what is actually there (a view may still ' +
    'be rendering, or the control may be named differently), then retry with what it shows. This is ' +
    'a miss, not a Reticle defect: there is nothing to report.',
  /**
   * The selector was underspecified, which is the caller's to fix and the same class as a miss.
   *
   * It reached the feedback ask for a punctuation reason: the text ends "pass an explicit `ref` from
   * reticle_query.", and the catch-all excludes a `reticle_*` name followed by `.` so a module path
   * in a stack trace stays an unanticipated crash. A tool named at the END of a sentence is
   * indistinguishable from one under that rule, so the whole message fell through and told the
   * caller their own ambiguous query might be a defect worth a root-cause report.
   */
  AMBIGUOUS_TARGET:
    'The call was valid and the selector matched SEVERAL elements, so nothing was acted on. Acting ' +
    'on one of them would report a verdict about an element you did not choose, which is the false ' +
    'green Reticle refuses to produce. The message above names each match: narrow the query with a ' +
    'role, name, testid or scope, or pass an explicit `ref` from reticle_query. This is an ' +
    'underspecified selector, not a Reticle defect: there is nothing to report.',
  NO_SUCH_OPTION:
    'That <select> has no option with the value you asked for, and the message above lists the ones ' +
    'it does have. Reticle refuses rather than assigning it: an unmatched value deselects everything, ' +
    'and the change event that follows has been observed persisting an empty setting into the app. ' +
    'Retry with one of the listed values — note they are option VALUES, which often differ from the ' +
    'visible labels shown in brackets. This is an invalid call, not a Reticle defect.',
  PRODUCTION_POLICY:
    'The production policy refused this act before it reached the site, and nothing was done. The ' +
    'call itself was valid. Do not retry it: the policy refuses it every time. Leave this step out, ' +
    'or, when the message names an intent, end the lease and acquire a new one whose ' +
    '`production.intent` names the action. This is a refusal by design, not a Reticle defect: there ' +
    'is nothing to report.',
  BAD_ARGUMENTS:
    "That call did not match the tool's schema — the message above names the tool and the exact " +
    "argument it wanted. Re-read that tool's parameters and retry with the missing or corrected " +
    'argument. This is an invalid call, not a Reticle defect: there is nothing to report.',
  WRONG_TARGET:
    'That action does not apply to this element — the ref resolved, the element just cannot take it ' +
    '(you cannot fill a <button>, submit outside a form, or upload to anything but <input ' +
    'type="file">). Call reticle_snapshot or reticle_query to find the control that does, or ' +
    'reticle_inspect on this ref to see what it actually is. This is an invalid call, not a Reticle ' +
    'defect: there is nothing to report.',
  NOT_EDITABLE:
    'The field is disabled or readonly, so a user could not edit it either — forcing the value would ' +
    'put the app in a state nobody can reach, which is why Reticle refuses. This is usually the app ' +
    'telling you something: drive whatever ENABLES the field (open the editor, satisfy the ' +
    'precondition) and act again. If the field should have been editable, that is a bug in the app, ' +
    'not in Reticle.',
  /**
   * Written as the ARGUMENT OBJECT the caller has to send, not as a dotted path.
   *
   * Measured on a benchmark run that spent its entire budget here: the refusal said "retry with
   * args.confirmDangerous=true", and the agent went looking for a parameter by that name, could not
   * find one at the top level of the schema, and re-read the tool list rather than retrying. The
   * flag IS documented — inside the `args` object's own description — so a dotted path pointing at
   * something that is not a top-level parameter is the whole distance between a one-line retry and
   * a lost budget.
   *
   * The classifier also stops a control that moves money, which is not "destructive". Naming the
   * real trigger words here keeps a refusal on a "Pay" button from reading as a malfunction. Only
   * words the classifier matches are named: `deploy` and `publish` are excluded on purpose (see
   * `core/src/verdict/security.ts`).
   */
  CONFIRM_DANGEROUS:
    'Reticle blocked a control whose label reads as consequential (delete, remove, revoke, pay…) ' +
    'on purpose. If you mean it, send the SAME call again with ' +
    '`args: { confirmDangerous: true }` — it goes inside the `args` object, not beside it. This is ' +
    'a deliberate refusal, not a defect: there is nothing to report.',
  RETICLE_BROWSER_COVERS:
    "The window over the target is Reticle's own browser (Google Chrome for Testing), opened by a " +
    'lease for a web task. When the web part is done, release it: reticle_run({ tool: "reticle_lease", ' +
    'args: { action: "release" } }) closes its window. Then act again. This is a deliberate ' +
    'refusal, not a defect: there is nothing to report.',
  COVERED_TARGET:
    'Another element covers the target, so a person could not click it, and Reticle did not send ' +
    'the click. Close or dismiss what covers it first (the refusal names it: usually a dialog, a ' +
    'menu or a toast), then act again. A transparent cover still catches a click, so it is a real ' +
    'cover. Only when you checked that a click reaches the target anyway, pass ' +
    '`args: { allowOccluded: true }`. This is a deliberate ' +
    'refusal, not a defect: there is nothing to report.',
  UNSUPPORTED_SURFACE:
    'That surface is a rich-text editor: it keeps its own document model, so `fill` and `type` ' +
    'refuse it rather than write the DOM and submit the old content. A contenteditable editor ' +
    '(Tiptap, ProseMirror) takes `insertText` with `{ text }`: it goes through the browser editing ' +
    'pipeline, so the editor model updates. An EditContext editor (Monaco, CodeMirror 6) cannot be ' +
    'typed into yet, because a scripted update fires no textupdate for its model: use `press` for ' +
    'a key. If the ref points at a wrapper, act on the editor inside it instead. If the page answers ' +
    "`unknown action 'insertText'`, its SDK predates the action: update its `@reticlehq/browser` package.",
  SDK_PREDATES_INSERT_TEXT:
    "The page answered `unknown action 'insertText'`, so its SDK is older than 2026-11-10, the day " +
    "`insertText` arrived. The action is valid, so the page's version is at fault, not the call: " +
    'update the `@reticlehq/browser` package it loads, then type again. Until then, use `press` for ' +
    'a key.',
  SDK_PREDATES_PASTE:
    "The page answered `unknown action 'paste'`, so its SDK is older than the `paste` action. The " +
    "action is valid, so the page's version is at fault, not the call: update the " +
    '`@reticlehq/browser` package it loads, then paste again. Do not change the arguments.',
  HOVER_NEEDS_POINTER:
    'Hover needs a real pointer: a synthetic mouseover does not apply CSS :hover, and Reticle ' +
    'refuses rather than reporting the styles as applied. Acquire a tab with ' +
    'reticle_run { tool: "reticle_lease", args: { action: "acquire", url } } — reticle_lease is not ' +
    'advertised under the default profile, so it is reached through reticle_run, not called ' +
    'directly — or ask the human to drive with `reticle drive` / RETICLE_CDP_URL. This is a ' +
    'deliberate refusal, not a defect: there is nothing to report.',
  TOKEN_REQUIRED:
    'The bridge binds beyond localhost and requires a pairing token. Set the same token in the SDK ' +
    'init (@reticlehq/core) and the Reticle server config, then reconnect.',
  SCOPE_MISMATCH:
    'A tab IS connected — it just belongs to a different project than the daemon is scoped to, so ' +
    'nothing is wrong with the app and there is nothing to report. The message above lists each ' +
    'connected session with its sessionId: pass that sessionId to this tool to target it, or ' +
    "restart the daemon from that app's directory so it becomes the default. Call reticle_sessions " +
    'for the same list at any time.',
  // "comes back under a NEW sessionId" was stated as fact and is not one: measured on a real
  // reload, the tab came back under the SAME id, so an agent told to look for a new one finds the
  // old one still listed and concludes the reload never happened. Refs are the part that is always
  // gone, and saying THAT is what the reader can act on either way.
  SESSION_GONE:
    'The tab this call was targeting disconnected while the command was in flight, so the command ' +
    'never completed — do not assume it applied or that it did not. Call reticle_sessions: a tab ' +
    'that reloaded may come back under the same sessionId or a new one, so match on url rather than ' +
    'on the id, and re-query for refs either way — every ref taken before the reload is gone. An ' +
    'empty list means the page was closed and the human has to reopen it.',
  DESKTOP_TIMEOUT:
    'The desktop app did not answer within the command window. Retry once: a first capture or a first ' +
    'read of a large window takes longer. If it repeats, look at the app: a dialog or a sheet that ' +
    'waits for the person, or a busy app. Do not lease a browser for it: a desktop app is not a tab.',
  COMPUTER_BEHIND:
    'The application is behind another application, so a person could not reach the control. ' +
    'This is a deliberate refusal, not a defect. Bring the application to the front: the action ' +
    '"focus" on its window with args { foreground: true }. Then act again.',
  COMPUTER_NO_SUCH_ACTION:
    'The computer realm has no action by that name, and the message lists the ones it has. It is ' +
    'not a defect in Reticle. Retry with one of the listed actions: for example "scroll" with ' +
    'args { fraction } or args { dy } in place of scrollIntoView.',
  COMPUTER_REFUSED:
    'The operating system refused the action, and the message says why. It is not a defect in ' +
    'Reticle. Read the page again, then take the step the message names.',
  COMPUTER_VALUE_CHANGED:
    'The field holds other text than the text sent. On a Mac this is often the system changing ' +
    'typed text: a capital first letter, or curly quotes in place of straight quotes. Read the ' +
    'field. If only capitals or quotes differ, check for the text the field holds, or set the ' +
    'value again with the action "fill".',
  LEASED_TIMEOUT:
    'Reticle owns this leased tab, so it is not throttled and no person can bring it forward. The ' +
    'page\'s own code is busy or stopped. Read reticle_observe { action: "console" } for what it hit, ' +
    'then retry once. If it times out again, release the lease and acquire a new one on the same ' +
    'url: a crashed renderer does not come back.',
  COMMAND_TIMEOUT:
    'The page did not answer within the command window. That is a fact about the page, not a Reticle ' +
    'failure: check reticle_sessions for `throttled`/`stale` on this session — a backgrounded tab is ' +
    'throttled and may never answer, so ask the human to bring it to the front or drive your own ' +
    'browser with reticle_run { tool: "reticle_lease", args: { action: "acquire", url } } — reticle_lease is ' +
    'not advertised under the default profile, so it is reached through reticle_run, not called ' +
    'directly. If the tab is in front, the page is busy or blocked (a long ' +
    'synchronous task, an alert/confirm dialog); reticle_console usually shows what it hit. Retry ' +
    'once the cause is addressed.',
  FLOW_STEP_MISSING:
    'A recorded step points at an element that is not on the page now. Either the app changed under ' +
    'the flow — run reticle_verify { action: "heal" } to re-anchor it, then reticle_verify{action:"flows"} — or an earlier step ' +
    'did not do what it used to, leaving the run on the wrong page: check reticle_snapshot to see ' +
    'where it actually is. This is app/flow drift, which is exactly what the flow exists to catch.',
  NO_POOL:
    'Reticle cannot launch its own browser here: the daemon-managed pool is absent, or Playwright ' +
    'has no Chromium installed (the message above says which). Run Reticle via `reticle mcp`, and ' +
    // Pinned to the bundled playwright: the unpinned command installs a revision this daemon never
    // looks at, so the human runs it, it succeeds, and nothing changes.
    'ask the human for `' +
    chromiumInstallCommand(bundledPlaywrightVersion()) +
    '` if that is what is missing. Meanwhile drive ' +
    'a tab the human already has open — reticle_sessions lists them.',
  /**
   * RETICLE_CHROMIUM_PATH names a browser the daemon cannot launch. The call was fine and so is the
   * Playwright install, so neither a retry nor the install command can help: only the daemon's own
   * environment can, and a running daemon keeps the values it started with.
   */
  CHROMIUM_PATH:
    `Reticle cannot launch the browser ${ReticleEnv.CHROMIUM_PATH} names (the message above says ` +
    'what is wrong with the path). The call itself was fine, so retrying it will not help, and ' +
    'neither will installing Chromium. Ask the human to fix that path, or unset it to use ' +
    "Playwright's own Chromium, in the environment the daemon starts from, then run " +
    '`npx @reticlehq/server serve --restart`. Meanwhile drive a tab the human already has open, which ' +
    'reticle_sessions lists. This is configuration, not a Reticle defect: there is nothing to report.',
  /**
   * The two ways a platform answer can refuse a drive. Neither is a fault, and both were telling the
   * agent that a perfectly understood refusal might be a defect in Reticle — which is how a person
   * who deliberately switched the harness off gets a bug report filed about their own decision.
   */
  HARNESS_OFF:
    'The Harness is off for this project (it is opt-in), or the workspace cannot drive it now. ' +
    'This is a deliberate refusal and there is nothing to report: drive the app yourself ' +
    'through the MCP tools — reticle_navigate, then reticle_act_and_wait with an `until` — which is ' +
    'the same verification without a model driving it.',
  /**
   * The Harness asked for on a project that is not linked to the platform. The call was valid, and
   * the refusal names reticle_act_and_wait as the alternative, which the catch-all below read as an
   * agent's malformed call: it was then told to fix arguments that were never wrong.
   */
  HARNESS_LOCKED:
    'An older Reticle platform locked the Harness on its setup score. Nothing to report: drive the ' +
    'journey yourself with reticle_act_and_wait and an `until` on its last step. Every tool works ' +
    'at any coverage.',
} as const;

/**
 * Which OWNER each recovery belongs to, for `tool_refused`.
 *
 * A `Record` over the recovery keys rather than a second table of patterns, and that is the point:
 * adding a recovery without classifying it does not compile. A parallel regex list would have been
 * correct on the day it was written and silently wrong at the next addition — the drift that has
 * already cost this repo a published number twice, and telemetry drift is not recoverable after the
 * fact.
 */
const REASON_OF: Record<keyof typeof RECOVERY, RefusalReason> = {
  // Reticle refuses on purpose: the person at the machine set the limit.
  OWNER_LIMIT: RefusalReason.UNSUPPORTED,
  NO_SESSION: RefusalReason.NO_SESSION,
  MULTIPLE_SESSIONS: RefusalReason.NO_SESSION,
  UNKNOWN_SESSION: RefusalReason.NO_SESSION,
  SCOPE_MISMATCH: RefusalReason.NO_SESSION,
  SESSION_GONE: RefusalReason.NO_SESSION,
  THROTTLED: RefusalReason.NOT_READY,
  COMMAND_TIMEOUT: RefusalReason.NOT_READY,
  LEASED_TIMEOUT: RefusalReason.NOT_READY,
  COMPUTER_BEHIND: RefusalReason.UNSUPPORTED,
  COMPUTER_NO_SUCH_ACTION: RefusalReason.BAD_ARGS,
  COMPUTER_REFUSED: RefusalReason.UNSUPPORTED,
  COMPUTER_VALUE_CHANGED: RefusalReason.UNSUPPORTED,
  DESKTOP_TIMEOUT: RefusalReason.NOT_READY,
  NO_POOL: RefusalReason.NOT_READY,
  CHROMIUM_PATH: RefusalReason.NOT_READY,
  TOKEN_REQUIRED: RefusalReason.NOT_READY,
  MISSING_BASELINE: RefusalReason.NO_MATCH,
  MISSING_RECORDING: RefusalReason.NO_MATCH,
  STALE_REF: RefusalReason.NO_MATCH,
  STALE_REF_AFTER_EDIT: RefusalReason.NO_MATCH,
  // The caller passed something that was never a ref: a malformed call, not a page that moved.
  UNISSUED_REF: RefusalReason.BAD_ARGS,
  NO_SUCH_OPTION: RefusalReason.NO_MATCH,
  TARGET_MISSED: RefusalReason.NO_MATCH,
  // Target resolution failed to name one element. NO_MATCH rather than BAD_ARGS: the arguments were
  // well-formed and the query simply did not identify a single node, same as a miss.
  AMBIGUOUS_TARGET: RefusalReason.NO_MATCH,
  FLOW_STEP_MISSING: RefusalReason.NO_MATCH,
  UNSUPPORTED_SURFACE: RefusalReason.UNSUPPORTED,
  SDK_PREDATES_INSERT_TEXT: RefusalReason.UNSUPPORTED,
  SDK_PREDATES_PASTE: RefusalReason.UNSUPPORTED,
  HOVER_NEEDS_POINTER: RefusalReason.UNSUPPORTED,
  NOT_EDITABLE: RefusalReason.UNSUPPORTED,
  CONFIRM_DANGEROUS: RefusalReason.UNSUPPORTED,
  COVERED_TARGET: RefusalReason.UNSUPPORTED,
  RETICLE_BROWSER_COVERS: RefusalReason.UNSUPPORTED,
  WRONG_TARGET: RefusalReason.UNSUPPORTED,
  // The call was valid; the drive's policy refuses what it asked for, as for a destructive control.
  PRODUCTION_POLICY: RefusalReason.UNSUPPORTED,
  BAD_ARGUMENTS: RefusalReason.BAD_ARGS,
  INVALID_NAME: RefusalReason.BAD_ARGS,
  // Nothing about the app or the call is wrong; the feature is switched off or unpaid for.
  HARNESS_OFF: RefusalReason.UNSUPPORTED,
  // The call is valid; the app is not instrumented enough for the Harness yet.
  HARNESS_LOCKED: RefusalReason.UNSUPPORTED,
};

/**
 * Which CAUSE each recovery names, for `tool_refused`. A `Record` for the same reason as `REASON_OF`:
 * a recovery added without a detail does not compile. A rule can name a narrower detail than its
 * recovery (`NO_POOL` covers three causes with one hint).
 */
const DETAIL_OF: Record<keyof typeof RECOVERY, RefusalDetail> = {
  OWNER_LIMIT: RefusalDetail.OWNER_LIMIT,
  NO_SESSION: RefusalDetail.NO_SESSION,
  MULTIPLE_SESSIONS: RefusalDetail.MULTIPLE_SESSIONS,
  UNKNOWN_SESSION: RefusalDetail.UNKNOWN_SESSION,
  SCOPE_MISMATCH: RefusalDetail.SCOPE_MISMATCH,
  SESSION_GONE: RefusalDetail.SESSION_GONE,
  THROTTLED: RefusalDetail.THROTTLED,
  COMMAND_TIMEOUT: RefusalDetail.COMMAND_TIMEOUT,
  LEASED_TIMEOUT: RefusalDetail.COMMAND_TIMEOUT,
  COMPUTER_BEHIND: RefusalDetail.COVERED_TARGET,
  COMPUTER_NO_SUCH_ACTION: RefusalDetail.BAD_ARGUMENTS,
  COMPUTER_REFUSED: RefusalDetail.UNSUPPORTED_SURFACE,
  COMPUTER_VALUE_CHANGED: RefusalDetail.NOT_EDITABLE,
  DESKTOP_TIMEOUT: RefusalDetail.COMMAND_TIMEOUT,
  NO_POOL: RefusalDetail.POOL_UNAVAILABLE,
  CHROMIUM_PATH: RefusalDetail.CHROMIUM_PATH,
  TOKEN_REQUIRED: RefusalDetail.TOKEN_REQUIRED,
  MISSING_BASELINE: RefusalDetail.MISSING_BASELINE,
  MISSING_RECORDING: RefusalDetail.MISSING_RECORDING,
  STALE_REF: RefusalDetail.STALE_REF,
  STALE_REF_AFTER_EDIT: RefusalDetail.STALE_REF_AFTER_EDIT,
  UNISSUED_REF: RefusalDetail.UNISSUED_REF,
  NO_SUCH_OPTION: RefusalDetail.NO_SUCH_OPTION,
  TARGET_MISSED: RefusalDetail.TARGET_MISSED,
  AMBIGUOUS_TARGET: RefusalDetail.AMBIGUOUS_TARGET,
  FLOW_STEP_MISSING: RefusalDetail.FLOW_STEP_MISSING,
  UNSUPPORTED_SURFACE: RefusalDetail.UNSUPPORTED_SURFACE,
  SDK_PREDATES_INSERT_TEXT: RefusalDetail.UNSUPPORTED_SURFACE,
  SDK_PREDATES_PASTE: RefusalDetail.UNSUPPORTED_SURFACE,
  HOVER_NEEDS_POINTER: RefusalDetail.HOVER_NEEDS_POINTER,
  NOT_EDITABLE: RefusalDetail.NOT_EDITABLE,
  CONFIRM_DANGEROUS: RefusalDetail.CONFIRM_DANGEROUS,
  COVERED_TARGET: RefusalDetail.COVERED_TARGET,
  RETICLE_BROWSER_COVERS: RefusalDetail.COVERED_TARGET,
  WRONG_TARGET: RefusalDetail.WRONG_TARGET,
  PRODUCTION_POLICY: RefusalDetail.PRODUCTION_POLICY,
  BAD_ARGUMENTS: RefusalDetail.BAD_ARGUMENTS,
  INVALID_NAME: RefusalDetail.INVALID_NAME,
  HARNESS_OFF: RefusalDetail.HARNESS_OFF,
  HARNESS_LOCKED: RefusalDetail.HARNESS_LOCKED,
};

/** Hint text back to its detail, as `REASON_BY_HINT` does for the reason. */
const DETAIL_BY_HINT: ReadonlyMap<string, RefusalDetail> = new Map(
  Object.entries(RECOVERY).map(([key, hint]) => [hint, DETAIL_OF[key as keyof typeof RECOVERY]]),
);

/** Hint text back to its reason. The hints are distinct strings, so this inverts cleanly. */
const REASON_BY_HINT: ReadonlyMap<string, RefusalReason> = new Map(
  Object.entries(RECOVERY).map(([key, hint]) => [hint, REASON_OF[key as keyof typeof RECOVERY]]),
);

/** Ordered match rules; the first hit wins. Substrings track the thrown messages they recover. */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Matches a message that opens with any of these sentences (their first sentence, as said). */
const startsWithAny = (sentences: readonly string[]): RegExp =>
  new RegExp(`^(?:${sentences.map((s) => escapeRegExp(s.split('. ')[0] ?? s)).join('|')})`);

interface RecoveryRule {
  readonly match: RegExp;
  readonly hint: string;
  /** A narrower cause than the hint's own `DETAIL_OF` entry, where one hint covers several. */
  readonly detail?: RefusalDetail;
}

const RULES: readonly RecoveryRule[] = [
  // First, because the message carries a path the user chose, and a path can hold any word a later
  // rule keys on. Without it the variable's name read as a `reticle_*` tool and the agent was told
  // its call failed the schema. Not anchored, so a launch error that wraps it is still caught. The
  // prefix has no regex metacharacters, so it is used as is.
  { match: new RegExp(CHROMIUM_PATH_REFUSAL_PREFIX), hint: RECOVERY.CHROMIUM_PATH },
  // The computer realm's own words for a limit the person set (peer/commands.ts).
  {
    match:
      /joined with --background-only|the person at the machine (?:paused|stopped|is using)|did not keep the keyboard|^The screen is locked\./,
    hint: RECOVERY.OWNER_LIMIT,
  },
  { match: /no browser session connected/i, hint: RECOVERY.NO_SESSION },
  { match: /multiple sessions connected/i, hint: RECOVERY.MULTIPLE_SESSIONS },
  { match: /no connected session with id/i, hint: RECOVERY.UNKNOWN_SESSION },
  { match: /throttled|backgrounded/i, hint: RECOVERY.THROTTLED },
  { match: /no baseline named/i, hint: RECOVERY.MISSING_BASELINE },
  { match: /no (?:active|compiled) recording named/i, hint: RECOVERY.MISSING_RECORDING },
  { match: /pairing token is required/i, hint: RECOVERY.TOKEN_REQUIRED },
  {
    // Credits spent, not entitled, or the platform not answering: deliberate refusals, each naming
    // its own way out, never "may be a defect in Reticle".
    match: startsWithAny([
      RefusalLead[PlatformRefusalCode.HARNESS_OFF],
      RefusalLead[PlatformRefusalCode.NEEDS_CARD],
      MSG_HARNESS_DISABLED,
      MSG_HARNESS_UNCLAIMED,
      MSG_HARNESS_UNCONFIRMED,
    ]),
    hint: RECOVERY.HARNESS_OFF,
  },
  // A credits sentence is core's own wording (core/src/artifacts/harness-credits.ts), not the
  // platform's: matching it is matching ourselves.
  { match: /credits are used\./, hint: RECOVERY.HARNESS_OFF },
  {
    // An older platform's "locked": an expected state, not a defect.
    match: new RegExp(`^${escapeRegExp(RefusalLead[PlatformRefusalCode.HARNESS_LOCKED])}`),
    hint: RECOVERY.HARNESS_LOCKED,
  },
  // Three conditions the daemon understands perfectly and still asked for a bug report about. Each
  // needs its own rule: none of them contains "no browser session connected" (the scope miss is
  // "no browser session FOR project 'x'", which is the opposite claim — sessions exist).
  {
    match:
      /scope mismatch|session\(s\) ARE connected (?:under a different project|with no projectId)/i,
    hint: RECOVERY.SCOPE_MISMATCH,
  },
  { match: /^session disconnected$|session .* never connected/i, hint: RECOVERY.SESSION_GONE },
  // A desktop app first: the generic rule below would send it to a backgrounded tab and a lease.
  {
    match: new RegExp(`timed out after \\d+ms\\. ${escapeRegExp(DESKTOP_TIMEOUT_LEAD)}`),
    hint: RECOVERY.DESKTOP_TIMEOUT,
  },
  // The computer realm's own refusals (adapters/realm/computer/src/peer/act-effect.ts). Each one
  // names its cause and its next step; without a rule each asked for a bug report.
  // Checked before the covered-target rules: their `$` anchor misses these longer variants (#2830).
  {
    match: /^a person cannot reach .*(is behind another application|is the front window)\./,
    hint: RECOVERY.COMPUTER_BEHIND,
  },
  { match: / did not take the value: it holds /, hint: RECOVERY.COMPUTER_VALUE_CHANGED },
  {
    match: /^the computer realm does not have the action /,
    hint: RECOVERY.COMPUTER_NO_SUCH_ACTION,
  },
  { match: / did not take the action: /, hint: RECOVERY.COMPUTER_REFUSED },
  {
    match: new RegExp(`timed out after \\d+ms\\. ${escapeRegExp(LEASED_TIMEOUT_LEAD)}`),
    hint: RECOVERY.LEASED_TIMEOUT,
  },
  { match: /^command '[^']*' timed out after/i, hint: RECOVERY.COMMAND_TIMEOUT },
  // Flow replay: the recorded anchor is gone. Ordinary drift, and the tool that fixes it exists.
  { match: /did not resolve in current page/i, hint: RECOVERY.FLOW_STEP_MISSING },
  // One hint for three causes: the agent's next step is the same, the fix for the user is not.
  { match: /browser pool unavailable/i, hint: RECOVERY.NO_POOL },
  {
    match: /browser pool is shut down/i,
    hint: RECOVERY.NO_POOL,
    detail: RefusalDetail.POOL_SHUT_DOWN,
  },
  {
    match: /Chromium is not installed/i,
    hint: RECOVERY.NO_POOL,
    detail: RefusalDetail.CHROMIUM_MISSING,
  },
  // The commonest post-action condition there is. Unmatched, it fell through to FEEDBACK_ASK and
  // told the agent a successful click's aftermath might be a bug in Reticle.
  // Before the general rule: the edit-aware refusal contains the general one's substring too, and
  // the first hit wins. "Your edit landed" is a next step; "the ref is stale" is a dead end.
  { match: /the code changed underneath it/i, hint: RECOVERY.STALE_REF_AFTER_EDIT },
  { match: /no longer resolves to an element/i, hint: RECOVERY.STALE_REF },
  { match: /no <option> with value/i, hint: RECOVERY.NO_SUCH_OPTION },
  // Every guard in the browser's executeAction. These are Reticle-authored refusals of an invalid
  // call, and ALL of them used to fall through to the feedback ask — including the destructive-action
  // block, which carries its own retry instruction and was still telling the agent Reticle might be
  // broken. Order matters: contenteditable and disabled/readonly are `cannot <verb> …` messages too,
  // so they must be tested before the general wrong-target rule.
  { match: /contenteditable/i, hint: RECOVERY.UNSUPPORTED_SURFACE },
  // A page whose SDK predates `insertText` answers this to a VALID action. The generic
  // `unknown action '<verb>'` rule read it as a bad argument, so the agent retried the same call
  // and never typed into the editor. Specific first: this one names the page's version as the fault.
  { match: /^unknown action 'insertText'/i, hint: RECOVERY.SDK_PREDATES_INSERT_TEXT },
  // The same for `paste` (#2285). The closing quote keeps an unknown `pasteHtml` a bad argument.
  { match: /^unknown action 'paste'/i, hint: RECOVERY.SDK_PREDATES_PASTE },
  // The EditContext refusal from insertText. Its message names no `contenteditable`, so it used to
  // fall through to the feedback ask — a deliberate refusal of a surface we cannot type into yet
  // read as "Reticle may be broken".
  { match: /EditContext/i, hint: RECOVERY.UNSUPPORTED_SURFACE },
  { match: /cannot hover without a real pointer/i, hint: RECOVERY.HOVER_NEEDS_POINTER },
  { match: /cannot \w+ a (disabled|readonly) </i, hint: RECOVERY.NOT_EDITABLE },
  // Both "action" and "native action" refusals need the same confirmation guidance.
  {
    match: /potentially destructive (?:\w+ )*(?:action|tool) blocked/i,
    hint: RECOVERY.CONFIRM_DANGEROUS,
  },
  { match: /^click refused: .* covers the target/i, hint: RECOVERY.COVERED_TARGET },
  // The computer realm's words for the same refusal (peer/commands.ts).
  // Reticle's own lease browser over a desktop app: first, so the generic cover hint does not win.
  {
    match: /^a person cannot reach .* of Google Chrome for Testing\b.* is over it\.?$/,
    hint: RECOVERY.RETICLE_BROWSER_COVERS,
  },
  { match: /^a person cannot reach .* is over it\.?$/, hint: RECOVERY.COVERED_TARGET },
  // Split in two because `^` binds to the FIRST alternative only. As one pattern this read as though
  // the anchor governed all four spellings; it never did, and the next person to add a fifth would
  // have had a coin-flip's chance of getting the behaviour they intended. The anchored spelling is
  // one Reticle authors at the start of its own message; the other three appear mid-message.
  { match: /^cannot [\w()]+ (?:a|an|into a|on a) </i, hint: RECOVERY.WRONG_TARGET },
  {
    match: /no form to submit|upload target must be|is not an HTMLElement/i,
    hint: RECOVERY.WRONG_TARGET,
  },
  // BEFORE the catch-all, which would otherwise claim this one.
  //
  // "target matched no element ... take a reticle_snapshot" names a `reticle_*` tool in its own
  // advice, so the catch-all below matched it and answered "That call did not match the tool's
  // schema". The call matched the schema perfectly; the element was not on the page. Sending an
  // agent to re-read arguments that were already correct costs it a turn, and this is the commonest
  // refusal there is.
  { match: /target matched no element/i, hint: RECOVERY.TARGET_MISSED },
  // Also BEFORE the catch-all, and for the same reason the line above is: the caller's query is the
  // thing to fix, so the answer must not be "re-read the tool's parameters" or a bug-report nudge.
  {
    match: /target matched \d+ elements and an action must not guess/i,
    hint: RECOVERY.AMBIGUOUS_TARGET,
  },
  // Before the catch-all: every refusal names `reticle_lease`, and the call was valid.
  { match: new RegExp(`^${PRODUCTION_REFUSAL_PREFIX}`), hint: RECOVERY.PRODUCTION_POLICY },
  // Authored by Reticle, about the caller's arguments: the message already names the valid answers.
  { match: /^unknown action '/i, hint: RECOVERY.BAD_ARGUMENTS },
  { match: /^unsupported query strategy '/i, hint: RECOVERY.BAD_ARGUMENTS },
  { match: /^\w+ requires a string `\w+`/i, hint: RECOVERY.BAD_ARGUMENTS },
  {
    match: new RegExp(`\`target\\.[a-z]+\`${escapeRegExp(TARGET_FIELD_STRING_SUFFIX)}`, 'i'),
    hint: RECOVERY.BAD_ARGUMENTS,
  },
  // A message naming a `reticle_*` tool or an `args.*` parameter is one WE authored about our own
  // API — an invalid call, not an unanticipated failure. Left unmatched it collected the feedback
  // ask, which pushed agents to file reports about their own bad arguments. Kept LAST so a specific
  // rule above always wins.
  //
  // Keyed on the tool/parameter NAME rather than on a sentence shape. The previous form wanted
  // `reticle_x { ... }` with braces AND requires/must/expected, which is one phrasing out of many;
  // measured live, a drag refusal reading "pass a ref from reticle_snapshot or reticle_query as
  // args.toRef" fell straight through and told the agent its own malformed call might be a Reticle
  // defect worth a root-cause report. That is the FOURTH patch to this same default, after the
  // executeAction guards, the destructive-action block, and two of the three spellings of
  // "potentially destructive ... blocked" — each one added a phrasing instead of changing the key.
  //
  // A path is deliberately excluded: `@reticlehq/server/dist/...` in a stack trace is a crash we did
  // NOT anticipate, and silencing the feedback ask there would lose the reports worth having. Hence
  // a word boundary before `reticle_` and a required space-or-punctuation after the name, so a tool
  // named in prose matches and a module path does not.
  {
    match: /(?:^|[\s'"`(])reticle_[a-z_]+(?![\w/.-])|(?:^|[\s'"`(])args\.[a-z][\w]*/i,
    hint: RECOVERY.BAD_ARGUMENTS,
  },
  // And a message telling the caller to SET something, which is one we wrote about their
  // configuration rather than an unanticipated failure. The FIFTH patch to this default, and keyed
  // on the instruction rather than on another phrasing: measured live, a first run with no key
  // answered "No model configured to drive the app: set ANTHROPIC_API_KEY to let Reticle explore it
  // for you" — the exact fix — and then told the reader it might be a Reticle defect worth a
  // root-cause report. Matching bare SCREAMING_SNAKE was considered and rejected: `ERR_MODULE_NOT_
  // FOUND` in a crash is precisely the report worth keeping.
  { match: /\bset\s+[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/, hint: RECOVERY.BAD_ARGUMENTS },
];

/**
 * The actionable next move for a known error message, or undefined when none is recognized.
 *
 * A message that already carries its own next action gets NO second one. The no-session diagnosis
 * inspects the machine and says which of three causes this actually is; pairing that with the
 * generic "ask the human to start their app" produced a result that contradicted itself — the error
 * saying a server is running and the recovery saying to go start one.
 */
export function recoveryFor(message: string): string | undefined {
  if (isUnissuedRefRefusal(message)) {
    return RECOVERY.UNISSUED_REF;
  }
  if (isSelfRecovering(message)) {
    return undefined;
  }
  return firstRule(message)?.hint;
}

/** The first rule that matches the message. The order of `RULES` decides. */
function firstRule(message: string): RecoveryRule | undefined {
  return RULES.find((rule) => rule.match.test(message));
}

/** A refusal's bucket, and the cause inside it when the recovery table can tell. */
export interface RefusalClass {
  readonly reason: RefusalReason;
  readonly detail?: RefusalDetail;
}

/**
 * WHY a tool refused, as one of the six buckets in core's `RefusalReason`.
 *
 * Reads the SAME rules `buildErrorPayload` reads, in the same order, so the reason we report and the
 * advice the agent got can never describe different things. Anything unrecognised is `other`, which
 * is the bucket that says the classifier has a blind spot — and a growing `other` is a finding about
 * this table rather than about anybody's app.
 */
export function refusalReasonFor(rawMessage: string, coded?: CodedRefusal): RefusalReason {
  return classifyRefusal(rawMessage, coded).reason;
}

/**
 * The bucket and, when the recovery table names one, the cause inside it. The cause comes from the
 * same rule that chose the agent's advice, so the two cannot disagree. No detail means no rule
 * matched, or the message diagnosed itself (`noSessionReason` carries that cause).
 */
export function classifyRefusal(rawMessage: string, coded?: CodedRefusal): RefusalClass {
  if (coded !== undefined) {
    return { reason: REASON_OF_CODE[coded.code] };
  }
  const message = zodArrayAsSentence(rawMessage);
  if (isUnissuedRefRefusal(message)) {
    return { reason: RefusalReason.BAD_ARGS, detail: RefusalDetail.UNISSUED_REF };
  }
  // The no-session diagnosis inspected the machine and named the cause itself, so it never reaches
  // the recovery table. It is the single largest refusal there is; missing it would gut the metric.
  if (message.includes(SELF_RECOVERING_MARKER)) {
    return { reason: RefusalReason.NO_SESSION };
  }
  for (const rule of SELF_RECOVERING) {
    if (rule.match.test(message)) {
      return { reason: rule.reason };
    }
  }
  // Same order as buildErrorPayload: a schema rejection is the agent's own call, whatever else in
  // the message might also match.
  if (ARGUMENT_REJECTION.test(message)) {
    return { reason: RefusalReason.BAD_ARGS };
  }
  if (INVALID_NAME_REJECTION.test(message)) {
    return { reason: RefusalReason.BAD_ARGS, detail: RefusalDetail.INVALID_NAME };
  }
  const rule = firstRule(message);
  if (rule === undefined) {
    return { reason: RefusalReason.OTHER };
  }
  const reason = REASON_BY_HINT.get(rule.hint) ?? RefusalReason.OTHER;
  const detail = rule.detail ?? DETAIL_BY_HINT.get(rule.hint);
  return detail === undefined ? { reason } : { reason, detail };
}

/**
 * A schema rejection: the call named a parameter that does not exist, or gave one the wrong type.
 *
 * Matched by the SHAPES the validators actually produce (zod's codes, and the MCP layer's wrapper),
 * because these are our own machinery talking, not the app.
 *
 * `did not parse` is the shape `parsePredicate` produces. It was added because removing the raw zod
 * array from that path ALSO removed the codes this pattern keys on — so a malformed predicate
 * stopped being recognised as the agent's mistake and started being blamed on Reticle, complete with
 * a request for a bug report. The e2e battery caught it (`no bad argument is blamed on Reticle`);
 * no unit test could, which is why one now exists below.
 */
/** Max issues rendered — a union rejection can emit one per member, which is how the array became unreadable. */
const MAX_RENDERED_ISSUES = 3;

/** The fields a zod issue always carries. Anything without both is not an issue array. */
interface ZodIssueShape {
  code: string;
  message: string;
  path?: unknown[];
  keys?: unknown[];
}

function isZodIssue(value: unknown): value is ZodIssueShape {
  if (typeof value !== 'object' || null === value) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return 'string' === typeof v['code'] && 'string' === typeof v['message'];
}

/** `["net","urlContains"]` → `net.urlContains`; an empty path means the object itself. */
function issueClause(issue: ZodIssueShape): string {
  if ('unrecognized_keys' === issue.code && Array.isArray(issue.keys)) {
    return `unknown field ${issue.keys.map(String).join(', ')}`;
  }
  const path = issue.path ?? [];
  return `${0 === path.length ? 'the arguments' : path.map(String).join('.')}: ${issue.message}`;
}

/**
 * A serialized zod issue array, rendered as a sentence. Anything else is returned untouched.
 *
 * This is the one boundary every agent-visible tool failure crosses, which is why the rewrite lives
 * here rather than in each tool. `parsePredicate` solved this for the three predicate tools by never
 * producing the array; it cannot help anywhere else, because the MCP SDK validates a tool's schema
 * BEFORE our handler runs. So `reticle_session` with no action — the commonest mistake there is —
 * never reaches the friendly "unknown action … expected: [tune, yield, …]" its handler already
 * builds, and the agent gets the raw array instead. Driven live against the shipped daemon.
 *
 * Conservative by construction: it only rewrites a JSON ARRAY whose every element carries both
 * `code` and `message`. A tool that legitimately returns JSON is left alone.
 */
function zodArrayAsSentence(message: string): string {
  const text = message.trim();
  if (!text.startsWith('[')) {
    return message;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return message; // not JSON at all — e.g. prose that happens to open with a bracket
  }
  if (!Array.isArray(parsed) || 0 === parsed.length || !parsed.every(isZodIssue)) {
    return message;
  }
  const shown = parsed.slice(0, MAX_RENDERED_ISSUES).map(issueClause).join('; ');
  const rest = parsed.length - MAX_RENDERED_ISSUES;
  return rest > 0 ? `${shown} (and ${String(rest)} more)` : shown;
}

/**
 * `unknown field` and `<path>: Required` are the shapes `zodArrayAsSentence` produces.
 *
 * Added for the same reason `did not parse` was: rendering the array as a sentence REMOVES the very
 * codes (`invalid_type`, `unrecognized_keys`) this pattern matched on, so a schema rejection fell
 * through to the generic branch and came back as "may be a defect in Reticle" — worse than the dump
 * it replaced, because it also asks for a bug report about the agent's own malformed call. This repo
 * has now made that mistake twice; the second time a test caught it before CI did.
 *
 * Widened a THIRD time for PR #182, which formats the MCP SDK's validation error at the argument
 * boundary — "Missing required parameter for reticle_session: action (one of: …)". That is better
 * prose than the field-level sentence below (it names the TOOL and the allowed VALUES) and it was
 * authored before this formatter existed, so it must not be punished for arriving first.
 */
const ARGUMENT_REJECTION =
  /Unrecognized key|unrecognized_keys|invalid_type|did not parse|unknown field|: Required\b|Missing required parameter|Invalid parameter for|Invalid arguments for tool|Unknown parameters? for|^Required |Expected \w+, received/i;

/**
 * What to say instead of asking for a bug report. The schema already stated the problem precisely;
 * this only says who can fix it and where to look.
 */
const ARGUMENT_RECOVERY =
  "That call did not match the tool's schema — the message above names the parameter. Nothing ran, " +
  'so no result is affected. Call reticle_tools { names: ["<tool>"] } for its exact parameters and ' +
  'retry.';

/**
 * `invalid <thing> name: <value>` — the shape every name validator in the server throws. Matched on
 * the phrasing rather than per-caller so a new store that validates a name is covered by default.
 */
const INVALID_NAME_REJECTION = /^invalid (?:[a-z]+ )*name: /i;

/**
 * The ask attached to errors we do NOT recognize. An unrecognized error is, by definition, the case
 * where Reticle failed in a way nobody anticipated — the single highest-value moment to hear from the
 * agent, and until now the moment where the agent worked around us in silence and we learned nothing.
 *
 * Deliberately NOT attached when a recovery hint matched: there the agent has a concrete next move,
 * and diverting it into filing a report about a failure we already understand costs a turn and tells
 * us nothing new.
 */
export const FEEDBACK_ASK =
  'This error is not one Reticle recognizes, which means it may be a defect in Reticle rather than in ' +
  'the app. If you believe Reticle misbehaved, call reticle_session { action: "feedback" } with a root-cause analysis and ' +
  'the call trace before moving on — that report is the only way this gets fixed.';

/** The error envelope sent to the agent: the message, plus a recovery hint when one is known. */
interface ErrorPayload {
  error: string;
  recovery?: string;
  feedback?: string;
  /** A coded refusal: what it is, and who does what next, as data. */
  code?: CodedRefusal['code'];
  next?: CodedRefusal['next'];
}

/** Which owner each coded refusal belongs to, for `tool_refused`. */
const REASON_OF_CODE: Record<CodedRefusal['code'], RefusalReason> = {
  // Nothing about the call is wrong; the project is not linked yet.
  [RefusalCode.HARNESS_NOT_LINKED]: RefusalReason.UNSUPPORTED,
};

/**
 * The code and next steps a thrown refusal carries (`HarnessNotLinkedError`), or undefined. Read from
 * the error itself, so a refusal is recognized by its code and never by a regular expression over
 * its sentence: the not-linked refusal was matched by its prose, and the prose was rewritten.
 */
export function codedRefusalOf(error: unknown): CodedRefusal | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const parsed = CodedRefusalSchema.safeParse({
    code: 'code' in error ? error.code : undefined,
    next: 'next' in error ? error.next : undefined,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Build the tool-error payload spliced at the MCP boundary. `recovery` is added when the error is
 * known; the feedback ask is added when it is NOT — the two are mutually exclusive by design, so the
 * agent always gets exactly one next move.
 */
export function buildErrorPayload(rawMessage: string, coded?: CodedRefusal): ErrorPayload {
  // Render the zod array BEFORE capping: the cap would otherwise truncate the JSON mid-issue and
  // leave an unparseable fragment as the agent's error text — the worst of both shapes.
  const message = capMessage(zodArrayAsSentence(rawMessage));
  // A coded refusal says who does what next itself: no hint beside it, and no bug-report ask.
  if (coded !== undefined) {
    return { error: message, code: coded.code, next: coded.next };
  }
  if (isUnissuedRefRefusal(message)) {
    return { error: message, recovery: RECOVERY.UNISSUED_REF };
  }
  // A self-diagnosing message gets NEITHER a generic recovery nor the feedback ask. It already
  // inspected the machine and named the cause; a second, contradictory hint is noise, and inviting a
  // bug report about a condition Reticle diagnosed itself is exactly backwards.
  if (isSelfRecovering(message)) {
    return { error: message };
  }
  // An argument rejection is the agent's to fix, not a Reticle defect. Reported from the field: a
  // clean `unrecognized_keys: ["value"]` came back wrapped in "may be a defect in Reticle", which
  // spends the agent's turn and fills the feedback channel with reports about malformed calls.
  if (ARGUMENT_REJECTION.test(message)) {
    return { error: message, recovery: ARGUMENT_RECOVERY };
  }
  // Reticle's own name validators rejecting a caller's value: an argument rejection that the schema
  // cannot express (the shape is a runtime pattern, not a type), so it needs its own arm.
  if (INVALID_NAME_REJECTION.test(message)) {
    return { error: message, recovery: RECOVERY.INVALID_NAME };
  }
  const recovery = recoveryFor(message);
  return recovery !== undefined
    ? { error: message, recovery }
    : { error: message, feedback: FEEDBACK_ASK };
}
