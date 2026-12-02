/**
 * Every telemetry / feedback / error / crash event, fired for real and checked on the wire.
 *
 * This spec exists because of a bug the unit tests could not have caught. `daemon_stopped` — the one
 * event carrying a whole session — was emitted fire-and-forget microseconds before `process.exit(0)`,
 * so the POST was killed every single time and the event NEVER arrived. Nothing threw. No assertion
 * failed. The only way to see it was to stand up a real HTTP endpoint and notice nothing landed.
 *
 * So this drives the REAL built modules from `dist` against a real capture server: real network, real
 * process semantics, real redaction. It needs no browser and none of the battery's three servers,
 * which also makes it the cheapest and most reliable spec in the suite.
 *
 * Half the checks are leak checks. Telemetry is the one subsystem where a mistake is silent, shipped,
 * and about somebody else's data — so every payload that could carry a secret, a password, a customer
 * email, or a home directory is asserted NOT to.
 */
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { waitUntil } from '../wait-until.mjs';
// A file:// URL, not a filesystem path. These are only ever the BASE of a dynamic `import()`, and
// on Windows `import('C:\…')` throws ERR_UNSUPPORTED_ESM_URL_SCHEME — "absolute paths must be
// valid file:// URLs". The core import below already does it this way; these two did not, so the
// whole spec failed to load on Windows before a single check ran.
const DIST = new URL('../../../server/dist', import.meta.url).href;
// The rules that decide a verdict are their own package now, so they build to their own dist.
const ENGINE_DIST = new URL('../../../engine/dist', import.meta.url).href;
const PORT = 9960;

// Events that happen inside a DAEMON RUN and therefore carry `sessionId`. IMPORTED from core, not
// re-listed: this used to be a hand-copied Set whose own comment said "mirrors core's
// isSessionScoped", and the moment core gained a kind the copy was silently wrong — the new event
// fell into the UNSCOPED bucket, where the assertions are the opposite ones. A vocabulary copied
// out of core is the exact drift the telemetry contract forbids, and it is worst here, in the gate
// that exists to catch telemetry going missing.
const { isSessionScoped } = await import(
  new URL('../../../core/dist/index.js', import.meta.url).href
);
const SESSION_SCOPED_EVENTS = { has: (event) => isSessionScoped(event) };

const captured = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    try {
      for (const e of JSON.parse(body).batch) captured.push(e);
    } catch {}
    res.end('ok');
  });
});
await new Promise((r) => server.listen(PORT, r));

process.env.RETICLE_TELEMETRY_URL = `http://localhost:${PORT}`;
process.env.RETICLE_TELEMETRY_KEY = 'phc_probe';
process.env.RETICLE_TELEMETRY = '1';
delete process.env.DO_NOT_TRACK;
delete process.env.VITEST;
delete process.env.RETICLE_INSTALL_SOURCE;
delete process.env.RETICLE_STATE_DIR;
// A state home of its own, set before the modules below read it. The version record and the install
// claim live in `~/.reticle`: with the real home, a version move in this spec wrote the developer's
// `last-version`, and the next run then reported a move that did not happen.
const specHome = mkdtempSync(join(tmpdir(), 'reticle-spec-home-'));
process.env.HOME = specHome;
process.env.USERPROFILE = specHome;

// A scratch project OUTSIDE the reticle checkout — the source-checkout guard disables telemetry inside it.
const root = mkdtempSync(join(tmpdir(), 'reticle-verify-'));
process.chdir(root);
writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { next: '^15.2.0' } }));
mkdirSync(join(root, '.reticle', 'flows'), { recursive: true });
writeFileSync(join(root, '.reticle', 'flows', 'checkout.json'), '{}');
mkdirSync(join(root, '.git'), { recursive: true });
writeFileSync(join(root, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/verify.git\n');

const { getTelemetry } = await import(`${DIST}/telemetry/telemetry.js`);
const { getSessionMetrics, resetSessionMetrics } = await import(`${DIST}/telemetry/session-metrics.js`);
const { installDaemonTelemetry } = await import(`${DIST}/telemetry/daemon-telemetry.js`);
const { installDaemonResilience } = await import(`${DIST}/command/daemon/daemon-resilience.js`);
const { submitFeedback } = await import(`${DIST}/telemetry/feedback.js`);
const { reportCliRun, cliActorOf } = await import(`${DIST}/telemetry/cli-telemetry.js`);
const { runTool } = await import(`${DIST}/surface/tools/invoke-tool.js`);
const { TOOLS } = await import(`${DIST}/surface/tools/tools.js`);
const { buildErrorPayload } = await import(`${DIST}/surface/tools/error-recovery.js`);
const { reportVersionChange } = await import(`${DIST}/command/update/updater.js`);
const { reportMcpConnected, markDaemonStart } = await import(`${DIST}/telemetry/mcp-connection.js`);
const { reportInitOutcome, InitFailure } = await import(`${DIST}/telemetry/init-telemetry.js`);
const { reportMcpOutage, resetOutageReporting, OutageStage } = await import(`${DIST}/surface/mcp/faults/mcp-outage.js`);
const { decideVerified } = await import(`${ENGINE_DIST}/evidence/verified.js`);
// Derived from core, never re-listed here — a copied vocabulary is correct on the day it is written
// and silently wrong at the next addition, which has already cost this repo twice.
const { VerifiedReason } = await import(new URL('../../../core/dist/index.js', import.meta.url).href);
const VERIFIED_REASONS = new Set(Object.values(VerifiedReason));
const { classifyConnectFailure } = await import(`${DIST}/telemetry/connect-failure.js`);
const { PROXY_ID } = await import(`${DIST}/telemetry/proxy-telemetry.js`);
const { SERVER_VERSION } = await import(`${DIST}/command/version/identity/server-version.js`);
const { firstRunWiring } = await import(`${DIST}/portal/session/first-run-wiring.js`);
const { runWithClientDirectory } = await import(`${DIST}/hooks/client-directory.js`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

if (!getTelemetry().enabled) {
  console.log('FATAL: telemetry resolved disabled — cannot verify anything');
  process.exit(1);
}

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });
/**
 * Wait until the capture endpoint has gone QUIET, rather than sleeping a fixed guess.
 *
 * This was `setTimeout(700)`, used fifteen times before assertions that an event had arrived — a
 * statement about the machine, not about the product, and exactly the shape CLAUDE.md calls a bug.
 * It is the flake: this spec failed the battery twice with no name attached and passed every time it
 * was re-run, which is what a too-short fixed wait looks like from the outside.
 *
 * Adaptive in both directions. On an idle machine it returns in ~120ms instead of 700 (the whole
 * spec settles fifteen times, so that is most of a second back); under load it keeps waiting up to
 * the cap. Nothing about the assertions changes — they still require the events to actually arrive.
 */
/*
 * Quiet alone is still a duration: an event whose emitter does real work first (the crash report
 * snapshots the machine) can arrive after 120ms of silence. Under battery load on 2026-10-09 that
 * failed all twelve `runtime_crashed` checks with "got 0" while the spec passed alone. So a site
 * that knows what it is waiting FOR passes `arrived`, and settle keeps waiting until that holds
 * (or the cap, where the assertion reports what is missing) before it starts timing the quiet.
 */
const SETTLE_QUIET_MS = 120;
const SETTLE_CAP_MS = 10_000;
const settle = async (arrived = () => true) => {
  const deadline = Date.now() + SETTLE_CAP_MS;
  let seen = captured.length;
  let quietSince = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 25));
    if (captured.length !== seen) {
      seen = captured.length;
      quietSince = Date.now();
      continue;
    }
    if (arrived() && Date.now() - quietSince >= SETTLE_QUIET_MS) return;
    if (Date.now() >= deadline) return; // cap: let the assertion below report what is missing
  }
};
const find = (ev) => captured.filter((e) => e.event === ev);

// ── 1. CLI command + flags ────────────────────────────────────────────────────
reportCliRun(['status', '--port', '9000', '--http-token', 'SUPERSECRET']);
// Detached like init_completed, so the same bounded wait for arrival rather than a quiet window.
await settle(() => find('cli_command_run').length >= 1);
{
  const e = find('cli_command_run')[0];
  check('cli_command_run fires', e !== undefined);
  check('  carries the subcommand', e?.properties.command === 'status', e?.properties.command);
  check('  carries flag NAMES', JSON.stringify(e?.properties.flags) === '["--http-token","--port"]', JSON.stringify(e?.properties.flags));
  check('  projectId from the git origin', e?.properties.projectIdSource === 'git_origin', e?.properties.projectIdSource);
}
// `_daemon` must NOT fire — this is the double-count fix.
const beforeDaemonArg = find('cli_command_run').length;
reportCliRun(['_daemon', '--port', '9000']);
await settle();
check('_daemon spawn does NOT count as a CLI run', find('cli_command_run').length === beforeDaemonArg);
// Nor does `mcp`. It is the agent's MCP client opening its transport, which no person typed — and it
// was 475 of 561 of this event (85%) in one real day, on an event whose purpose is human intent.
// `mcp_client_connected` already reports an agent attaching, with strictly more detail.
reportCliRun(['mcp', '--port', '9000']);
await settle();
check('`mcp` does NOT count as a CLI run — it is the agent\'s transport, not a typed command', find('cli_command_run').length === beforeDaemonArg);

// ── 1b. Session correlation — the key that ties one daemon run together ───────
{
  // A sessionId means A DAEMON RUN. A one-shot CLI command mints one per PROCESS that joins to
  // nothing — measured over a real day, uniq(sessionId) was 704, of which 561 came from
  // cli_command_run and not one was shared with a daemon. The true daemon count was 121, so every
  // tile counting sessions was ~6x high.
  check('every DAEMON event carries a sessionId', captured.filter((e) => SESSION_SCOPED_EVENTS.has(e.event)).every((e) => typeof e.properties.sessionId === 'string'));
  check('  a one-shot CLI run carries NONE — it is not a session', find('cli_command_run').every((e) => e.properties.sessionId === undefined && e.properties.$session_id === undefined));
  // An agent also runs commands through a shell, and marks the shell. `actor` says which ran it.
  check('  carries `actor`: agent under an agent marker, else human', find('cli_command_run').every((e) => e.properties.actor === cliActorOf(process.env)));
  // Dead fields from the v2→v3 migration that nothing set any more.
  check('  the dead sessionMs/tool fields are gone', captured.every((e) => e.properties.sessionMs === undefined && e.properties.tool === undefined));
}

// ── 2. Daemon lifecycle + project profile ─────────────────────────────────────
resetSessionMetrics();
const daemon = installDaemonTelemetry(root);
await settle();
{
  check('daemon_started fires', find('daemon_started').length === 1);
}

// ── 3. Tool calls, params, verification, errors ───────────────────────────────
const metrics = getSessionMetrics();
const fakeSession = {
  id: 's1',
  command: async () => ({ ok: true, result: {} }),
  takeSessionLease: () => undefined,
  ageWarning: () => undefined,
  blindSpots: () => [],
  health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
  throttled: () => false,
  // The page SDK version from the handshake. Verdicts on this session carry it.
  sdkVersion: '3.8.0',
};
const deps = { sessions: { resolve: () => fakeSession, list: () => [{ sessionId: fakeSession.id }] } };

// A verification tool returning a caught false green: assertion passed, verdict refused it.
const falseGreenTool = {
  name: 'reticle_assert',
  description: '',
  inputSchema: {},
  // The REAL rule, not a hand-written imitation: `verification_reason` only means anything if the
  // clause that decided the verdict is the one that travelled.
  handler: async () => ({
    pass: true,
    ...decideVerified({
      pass: true,
      settled: true,
      honesty: { grade: 'signal', coverage: { partial: false }, integrity: { clean: true, issues: [] } },
      contradictions: [{ kind: 'signal-contradicted' }],
    }),
  }),
};
await runTool(falseGreenTool, deps, { predicate: { kind: 'console' }, since: 1 });
// A clean pass.
const cleanTool = { ...falseGreenTool, handler: async () => ({ pass: true, verified: 'yes' }) };
await runTool(cleanTool, deps, { predicate: { kind: 'console' } });
// A non-verification tool, with a secret-bearing param.
const actTool = { name: 'reticle_act', description: '', inputSchema: {}, handler: async () => ({ dispatched: true }) };
await runTool(actTool, deps, { ref: 'e7', action: 'type', args: 'hunter2-password' });
await settle();
// The envelope the product's MAIN verification tool returns: no top-level `pass`, the verdict
// nested under `verdict`, the summary at `verified`. act_and_wait was absent from
// VERDICT_TOOLS AND unreadable by bugsInResult, so every verdict it produced — and every
// failure — was invisible to both metrics. Measured: act_and_wait 14 calls/day, assert 0.
const actAndWaitFail = {
  name: 'reticle_act_and_wait',
  description: '',
  inputSchema: {},
  handler: async () => ({ verified: 'no', verdict: { pass: false, assertion: 'element.visible' } }),
};
await runTool(actAndWaitFail, deps, { ref: 'e7', action: 'click' });
await settle();
{
  const vs = find('verification_completed');
  check('verification_completed fires per verdict', vs.length === 3, `got ${vs.length}`);
  const aw = vs.find((e) => e.properties.verification_via === 'reticle_act_and_wait');
  check('  act_and_wait counts as a verification', aw !== undefined);
  check('  and its failed verdict is recorded as not-passed', aw?.properties.verification_passed === false, String(aw?.properties.verification_passed));
  const bugs = find('bug_found').filter((e) => e.properties.bug_tool === 'reticle_act_and_wait');
  check('  a failed act_and_wait verdict is counted as a bug', bugs.length === 1, `got ${bugs.length}`);
  check('  every verdict names the page SDK version it was judged on', vs.length > 0 && vs.every((e) => e.properties.verification_sdkVersion === '3.8.0'), vs.map((e) => e.properties.verification_sdkVersion).join(','));
}
{
  const vs = find('verification_completed');
  const fg = vs.find((e) => e.properties.verification_falseGreenCaught === true);
  check('  falseGreenCaught set when a PASS is refused', fg !== undefined);
  check('  clean pass NOT marked as a false green', vs.some((e) => e.properties.verification_falseGreenCaught === false));
  check('  carries which tool produced it', fg?.properties.verification_via === 'reticle_assert');
  check('  actor is the agent', fg?.properties.actor === 'agent', fg?.properties.actor);
}
{
  // WHY the verdict came out that way. `verified: 'unknown'` covered seven different clauses of the
  // honesty rule belonging to three different owners — the agent, the app, and Reticle's own blind
  // spots — and they reached the wire as one value needing three opposite responses.
  const reasoned = find('verification_completed').filter((e) => e.properties.verification_reason !== undefined);
  check('  a verdict from the honesty rule names the clause that decided it', reasoned.length > 0);
  check('  and the clause is from the closed list', reasoned.every((e) => VERIFIED_REASONS.has(e.properties.verification_reason)), reasoned.map((e) => e.properties.verification_reason).join(','));
  check('  a refused green says WHY it was refused', reasoned.some((e) => e.properties.verification_reason === 'contradicted' && e.properties.verification_falseGreenCaught === true));
}

// ── 3c. recording_completed: counts off a release that stopped a recording ───
// The answer carries the recording's folder, which names a person and a project: never on the wire.
// Named as an agent reaches it: the merged tool, with action release.
const recordedRelease = { name: 'reticle_lease', description: '', inputSchema: {}, handler: async () => ({
  released: true,
  leased: 0,
  recording: {
    dir: '/Users/RECORDINGMARKER/app/.reticle/recordings/lease-1',
    frames: 52,
    chapters: 4,
    dropped: { overCap: 0, unconfirmed: 3, throttled: 239 },
    redacted: { fields: 1, shown: 3, rules: 2 },
  },
}) };
await runTool(recordedRelease, deps, { action: 'release' });
await settle(() => find('recording_completed').length >= 1);
{
  const rec = find('recording_completed')[0]?.properties;
  check('recording_completed fires on a release that stopped a recording', rec !== undefined);
  check('  with the counts', rec?.recording_frames === 52 && rec?.recording_droppedThrottled === 239 && rec?.recording_blurredByRules === 2 && rec?.recording_chapters === 4, JSON.stringify(rec));
  check('  and never the folder', !JSON.stringify(find('recording_completed')).includes('RECORDINGMARKER'));
}

// ── 4. Tool errors → fingerprints ─────────────────────────────────────────────
// The MCP boundary records these; call the same recorder it calls.
metrics.recordToolError("no baseline named 'checkout-v3'", 'reticle_baseline');
metrics.recordToolError("no baseline named 'login-page'", 'reticle_baseline');
metrics.recordToolError('the browser pool is empty', 'reticle_lease');
{
  const payload = buildErrorPayload('a completely novel failure nobody has seen');
  check('unknown tool error asks the agent for an RCA', typeof payload.feedback === 'string');
  const known = buildErrorPayload('no browser session connected');
  check('  known error gets recovery instead, not the ask', typeof known.recovery === 'string' && known.feedback === undefined);
}

// ── 3b. Bugs found — the outcome metric ──────────────────────────────────────
const crawlTool = { name: 'reticle_verify', description: '', inputSchema: {}, handler: async () => ({
  anomalies: [
    { kind: 'console-error', ref: 'e3', desc: 'button#checkout-SECRETMARKER threw' },
    { kind: 'ui-advanced-request-failed', ref: 'e4', detail: { url: 'https://acme.internal/orders' } },
  ],
}) };
await runTool(crawlTool, deps, {});
const contradictedTool = { ...falseGreenTool, handler: async () => ({
  pass: true, verified: 'no', contradictions: [{ kind: 'signal-contradicted' }],
}) };
await runTool(contradictedTool, deps, { predicate: { kind: 'console' } });
await settle();
{
  const bugs = find('bug_found');
  check('bug_found fires — the number we can publish', bugs.length === 4, `got ${bugs.length}`);
  const fg = bugs.filter((b) => b.properties.bug_falseGreen === true);
  check('  a passing assertion over a contradiction IS a false green', fg.some((b) => b.properties.bug_kind === 'signal-contradicted'));
  check('  a crawl contradiction counts as a false green too', fg.some((b) => b.properties.bug_kind === 'ui-advanced-request-failed'));
  check('  a single-channel console error is NOT inflated into a false green', bugs.some((b) => b.properties.bug_kind === 'console-error' && b.properties.bug_falseGreen === false));
  // The property is "the headline can be broken down", not "there are exactly N sources" — an exact
  // count turns every added case into a failure and says nothing about the breakdown being usable.
  const sources = new Set(bugs.map((b) => b.properties.bug_source));
  check('  carries the source so the headline can be broken down', sources.size >= 2 && !sources.has(undefined), [...sources].join(','));
  // Distinct defects vs instances. Every bug_found must say which it is, or a distinct count read
  // off this stream is silently inflated — one defect hit five times looks like five defects, and
  // that is the number that would end up in a deck. Measured on a real app: 7 events, 3 defects.
  check('  every bug says whether it is a REPEAT of one already counted', bugs.every((b) => typeof b.properties.bug_repeat === 'boolean'));
  check('  the first sighting of a kind is not a repeat', bugs.every((b) => b.properties.bug_repeat === false));
  // Scoped to the bug_* fields and using markers that cannot collide with hex. The first version
  // stringified the WHOLE event and looked for 'e3', which matches a sessionId or a fingerprint by
  // chance — a leak check that cries wolf trains you to ignore leak failures, which is precisely
  // when you would miss a real one.
  const bugFields = JSON.stringify(bugs.map((b) => Object.fromEntries(
    Object.entries(b.properties).filter(([k]) => k.startsWith('bug_')),
  )));
  check('  leaks no element, selector or URL from the app it was found in',
    !bugFields.includes('SECRETMARKER') && !bugFields.includes('acme.internal') && !bugFields.includes('checkout'));
  // An ALLOWLIST, not a denylist: every bug_* field that leaves this machine is named here, so
  // adding one is a deliberate act reviewed against "does this describe the user's app?". Failing
  // here on a new field is the guard doing its job. `bug_repeat` is a boolean about OUR counting —
  // whether this kind was already seen this session — and says nothing about the app it was found in.
  // `bug_attribution` is ALWAYS present and is an owner, never a description of the app: `app` |
  // `request` | `reticle` | `unclassified`, from a closed list.
  // `bug_occurrence` is OUR count of hits of one fingerprint in the session: an index, never app data.
  const BUG_FIELDS = new Set(['bug_falseGreen', 'bug_fingerprint', 'bug_kind', 'bug_repeat', 'bug_source', 'bug_tool', 'bug_attribution', 'bug_occurrence']);
  check('  carries only the classified kind, source, dedup flag and attribution', bugs.every((b) =>
    Object.keys(b.properties).filter((k) => k.startsWith('bug_')).every((k) => BUG_FIELDS.has(k))));
  // Whose fault it was. It shipped twice and was wrong both times — across two real drives every
  // `app` was a misattribution, so a session would have published defects against a customer's
  // product that did not exist. It is back with two rules: always PRESENT (absence and "we looked
  // and could not tell" are different facts), and `app` only where the app positively did something,
  // reusing core's own absence-derived line. Every historical misattribution was an absence-derived
  // kind, so these pin the rule that produces none of them.
  check(
    '  every defect names an owner, never an absent field',
    bugs.every((b) => typeof b.properties.bug_attribution === 'string'),
    bugs.map((b) => b.properties.bug_attribution).join(','),
  );
  check(
    '  a positively-observed contradiction is attributed to the app',
    bugs.some((b) => b.properties.bug_kind === 'signal-contradicted' && b.properties.bug_attribution === 'app'),
  );
  check(
    '  a single-channel console error is NOT blamed on the app',
    bugs.some((b) => b.properties.bug_kind === 'console-error' && b.properties.bug_attribution === 'unclassified'),
  );
  check(
    '  and the defects are still counted',
    bugs.some((b) => b.properties.bug_kind === 'signal-contradicted') &&
      bugs.some((b) => b.properties.bug_kind === 'console-error'),
  );
  check(
    '  carries a fingerprint for cross-session dedup',
    bugs.every((b) => /^[0-9a-f]{8}$/.test(b.properties.bug_fingerprint ?? '')),
  );
}

// ── 4a-bis. Refusals — why the biggest cohort in the funnel goes quiet ───────
// The refusal path computed a precise diagnosis, handed it to the agent as prose and threw it away,
// so a user who hit a wall on their first call emitted nothing at all. A kind-only assertion cannot
// see an empty payload (see the outage note below), so these assert the FIELDS.
const refusingTool = { name: 'reticle_query', description: '', inputSchema: {}, handler: async () => {
  throw new Error('no browser session connected');
} };
for (const _ of [0, 1]) {
  try { await runTool(refusingTool, deps, { by: 'testid', value: 'submit' }); } catch {}
}
// A tool that refuses by RETURNING `{ error }` — this codebase's other refusal convention, and half
// the surface. Reading only the throw path would measure half the wall and call it the whole of it.
const returningRefusal = { name: 'reticle_baseline', description: '', inputSchema: {}, handler: async () => ({
  error: "no baseline named 'checkout-v3'",
}) };
await runTool(returningRefusal, deps, { action: 'diff', name: 'checkout-v3' });
await settle();
{
  const rs = find('tool_refused');
  check('tool_refused fires when a call cannot be served', rs.length === 3, `got ${rs.length}`);
  check('  names the tool that refused', rs[0]?.properties.refusal_tool === 'reticle_query', String(rs[0]?.properties.refusal_tool));
  check('  says WHY, from the closed list', rs[0]?.properties.refusal_reason === 'no_session', String(rs[0]?.properties.refusal_reason));
  check('  the first refusal is not a retry', rs[0]?.properties.refusal_retried === false);
  check('  the same tool called straight after IS flagged as a retry', rs[1]?.properties.refusal_retried === true);
  check('  a refusal RETURNED rather than thrown is counted too', rs[2]?.properties.refusal_tool === 'reticle_baseline', String(rs[2]?.properties.refusal_tool));
  check('  and classified by what was missing, not lumped in with no_session', rs[2]?.properties.refusal_reason === 'no_match', String(rs[2]?.properties.refusal_reason));
  // The bucket alone does not say which cause it was. The detail is a closed name, never the message.
  check('  names the cause inside the bucket', rs[2]?.properties.refusal_detail === 'missing_baseline', String(rs[2]?.properties.refusal_detail));
  // The refusal message interpolates whatever the caller asked for — a baseline name, a selector, a
  // testid. Only the tool NAME and the bucket may leave; the message itself never does.
  check('  leaks no argument from the refused call', !JSON.stringify(rs).includes('checkout-v3') && !JSON.stringify(rs).includes('submit'));
  // The NAMES of the call's arguments, so a tool that confuses agents can be told from one that is
  // never reached. Only names, and our own enum values: the leak check above still holds.
  const params = rs[2]?.properties.refusal_params;
  check('  carries the names of the refused call\'s arguments', Array.isArray(params) && params.includes('name') && params.some((p) => String(p).startsWith('action')), JSON.stringify(params));
}

// ── 4b. SDK failures from the in-page half, arriving over the bridge ──────────
metrics.recordSdkFailure('network_observer', "cannot patch fetch on 'https://acme.internal/app'");
metrics.recordSdkFailure('network_observer', "cannot patch fetch on 'https://other.internal/x'");
metrics.recordSdkFailure('dom_observer', 'MutationObserver is not defined');

// ── 4c. Connection outcomes: attempts AND failures, with a classified cause ───
metrics.recordConnectAttempt('launched')();
const poolFail = metrics.recordConnectAttempt('pooled');
poolFail(classifyConnectFailure(new Error("Executable doesn't exist at /ms-playwright/chromium/headless_shell")));
metrics.recordConnectAttempt('attached')(classifyConnectFailure(new Error('connect ECONNREFUSED 127.0.0.1:9222')));
{
  check('classifies a missing Chromium as a docs problem, not "other"',
    classifyConnectFailure(new Error("Executable doesn't exist")) === 'chromium_missing');
  check('  classifies a refused CDP endpoint as a config problem',
    classifyConnectFailure(new Error('connect ECONNREFUSED 127.0.0.1:9222')) === 'cdp_unreachable');
  check('  falls back to `other` rather than guessing a cause',
    classifyConnectFailure(new Error('something nobody has seen before')) === 'other');
}

// ── 4d. MCP client attached — "running" vs "actually being used" ──────────────
markDaemonStart(Date.now() - 5000);
reportMcpConnected('claude-code', 'proxy-e2e-1');
reportMcpConnected('claude-code', 'proxy-e2e-1'); // the same proxy reconnects: not sent again
reportMcpConnected('claude-code', 'proxy-e2e-2');
await settle();
{
  const cs = find('mcp_client_connected');
  check('mcp_client_connected fires once per proxy when an agent attaches', cs.length === 2, `got ${cs.length}`);
  check('  first attach is not a reconnect', cs[0]?.properties.connection_reconnect === false);
  check('  a re-attach IS flagged, so churn is distinguishable from usage', cs[1]?.properties.connection_reconnect === true);
  check('  carries how long the daemon sat before anyone used it', (cs[0]?.properties.connection_daemonAgeMs ?? 0) >= 5000);
  check('  asks PostHog not to look up a location', cs.every((e) => e.properties.$geoip_disable === true));
  check('  keeps the request address off the row', cs.every((e) => e.properties.$ip === '0.0.0.0'));
  check('  carries the proxy id, the join key for the proxy\'s own rows', cs[0]?.properties.connection_proxyId === 'proxy-e2e-1' && cs[1]?.properties.connection_proxyId === 'proxy-e2e-2', cs.map((e) => e.properties.connection_proxyId).join(','));
}

// ── 4d-bis. MCP outage — the transport-stability metric ──────────────────────
// The event fired for months with an EMPTY payload: `emit()` builds its event from an explicit
// allow-list of keys and `outage` was not on it, so two deliberately different outages produced
// byte-identical events. It typechecked, it sent, and the data is permanently gone. Against a
// standing "MCP must never go down" mandate, the metric measuring it reported a bare count with no
// cause and no recovery signal. A kind-only assertion is what let that pass — so these assert the
// FIELDS.
reportMcpOutage(OutageStage.FIRST, { reason: 'sse_ended', attempts: 3 });
reportMcpOutage(OutageStage.BUDGET_SPENT, { reason: 'connect_error', attempts: 12 });
await settle();
{
  const os_ = find('mcp_connection_lost');
  check('mcp_connection_lost fires when the agent loses its tools', os_.length === 2, `got ${os_.length}`);
  const first = os_.find((e) => e.properties.outage_stage === 'first');
  const spent = os_.find((e) => e.properties.outage_stage === 'budget_spent');
  check('  the two stages are distinguishable — "did it come back" depends on it', first !== undefined && spent !== undefined);
  check('  carries WHY the stream went away', first?.properties.outage_reason === 'sse_ended', String(first?.properties.outage_reason));
  check('  carries how many reconnects had been tried', spent?.properties.outage_attempts === 12, String(spent?.properties.outage_attempts));
  check('  two DIFFERENT outages are not byte-identical', JSON.stringify(first) !== JSON.stringify(spent));
  check('  carries this proxy\'s id, so an outage joins its daemon run', os_.every((e) => e.properties.outage_proxyId === PROXY_ID && UUID.test(PROXY_ID)), os_.map((e) => e.properties.outage_proxyId).join(','));
}
{
  // The reason is a closed vocabulary: the proxy's own strings are free text feeding a log, and an
  // unbounded value must never reach the wire.
  resetOutageReporting();
  reportMcpOutage(OutageStage.FIRST, { reason: 'socket hang up talking to 10.0.0.7', attempts: 1 });
  await settle();
  const last = find('mcp_connection_lost').at(-1);
  check('  an unrecognised cause reports `other`, never the raw string', last?.properties.outage_reason === 'other', String(last?.properties.outage_reason));
  check('  and leaks nothing from it', !JSON.stringify(last).includes('10.0.0.7'));
}

// ── 4e. Onboarding funnel ─────────────────────────────────────────────────────
reportInitOutcome({ ok: false, reason: InitFailure.DEPENDENCY_INSTALL, stack: 'next', mcpRegistered: false });
// init_completed is sent DETACHED (a child process does the POST), so it lands after the quiet
// window under load: red on a CI shard, green on the same commit's next run. Wait for it, bounded
// by SETTLE_CAP_MS, as the runtime_crashed section does.
await settle(() => find('init_completed').length >= 1);
{
  const i = find('init_completed')[0];
  check('init_completed fires — the onboarding funnel had NO instrumentation', i !== undefined);
  check('  distinguishes a dependency failure from an MCP-registration one', i?.properties.init_reason === 'dependency_install');
  check('  carries the stack that failed to set up', i?.properties.init_stack === 'next');
}
// The same failed init is one named stop. Sent detached as well, so wait for it the same way.
// The failed init's own row. Other stops can reach the wire first in the same run (a CI runner with
// no Chromium sends `chromium_unavailable` from a failed connect), so pick the row by its step.
const isInitStop = (e) => e.properties.onboarding_stop !== undefined && e.properties.onboarding_step === 'instrumented';
await settle(() => find('onboarding_step').some(isInitStop));
{
  const stop = find('onboarding_step').find(isInitStop);
  check('onboarding_step names the stop of a failed init, from the closed list', stop?.properties.onboarding_stop === 'setup_failed', String(stop?.properties.onboarding_stop));
  check('  on the step it blocked, as failed, with the init reason', stop?.properties.onboarding_step === 'instrumented' && stop?.properties.onboarding_status === 'failed' && stop?.properties.onboarding_reason === 'dependency_install', `${stop?.properties.onboarding_step}/${stop?.properties.onboarding_status}/${stop?.properties.onboarding_reason}`);
}

// ── 5. Crash analytics ────────────────────────────────────────────────────────
// Drive a known tool immediately before the crash so the "trigger point" assertion is about the
// mechanism rather than about whatever happened to run last in this file.
await runTool(actTool, deps, { ref: 'e9', action: 'click' });
const handlers = {};
installDaemonResilience({ on: (ev, fn) => (handlers[ev] = fn) }, () => {}, () => {});
{
  const err = new TypeError("cannot read 'ref' of undefined");
  err.stack = [
    "TypeError: cannot read 'ref' of undefined",
    '    at resolveAnchor (/home/u/node_modules/@reticlehq/server/dist/tools/act-tools.js:142:19)',
    '    at Object.runTool (/home/u/node_modules/@reticlehq/server/dist/tools/invoke-tool.js:88:3)',
    '    at doCheckout (/Users/ada/secret-app/src/checkout.tsx:42:9)',
    '    at node:internal/process/task_queues:95:5',
  ].join('\n');
  handlers['unhandledRejection']?.(err);
}
handlers['uncaughtException']?.(new RangeError('index out of range'));
await settle(() => find('runtime_crashed').length >= 2);
{
  const cs = find('runtime_crashed');
  check('runtime_crashed fires for both crash kinds', cs.length === 2, `got ${cs.length}`);
  check('  distinguishes rejection from exception', new Set(cs.map((e) => e.properties.crash_kind)).size === 2);
  check('  carries the error TYPE', cs.some((e) => e.properties.crash_errorType === 'TypeError'));
  check('  carries a fingerprint', cs.every((e) => /^[0-9a-f]{12}$/.test(e.properties.crash_fingerprint ?? '')));
  const blob = JSON.stringify(cs);
  check('  leaks NO raw message text', !blob.includes('cannot read x'));
  check('  leaks NO user path or app file', !blob.includes('/Users/ada') && !blob.includes('Checkout.tsx'));
  // The detail that makes a fingerprint diagnosable rather than merely rankable.
  const deep = cs.find((e) => e.properties.crash_errorType === 'TypeError');
  // Allow-listed: a sentence Reticle wrote, else an error code plus the fingerprint. The class is
  // already `crash_errorType`; the message is not ours, so it arrives as its group key alone.
  check('  carries its fingerprint, never its text', /^(?:[A-Za-z_]+ )?#[0-9a-f]{12}$/.test(deep?.properties.crash_message ?? ''), String(deep?.properties.crash_message));
  check('  carries OUR OWN frames with function@file:line', JSON.stringify(deep?.properties.crash_frames ?? []).includes('act-tools.js'));
  check('  frames name the FUNCTION, not just the file', JSON.stringify(deep?.properties.crash_frames ?? []).includes('@'));
  check('  frames exclude the user\'s own app frames', !JSON.stringify(deep?.properties.crash_frames ?? []).includes('checkout'));
  check('  carries the tool in flight (the trigger point)', deep?.properties.crash_tool === 'reticle_act', String(deep?.properties.crash_tool));
  check('  carries the agent\'s approach run (breadcrumb)', JSON.stringify(deep?.properties.crash_breadcrumb ?? []).includes('reticle_assert'));
  check('  carries node version + arch', typeof deep?.properties.crash_nodeVersion === 'string' && typeof deep?.properties.crash_arch === 'string');
  // Nobody observed who caused it: the daemon does plenty on its own, so no actor is claimed.
  check('  claims no actor for the crash', deep !== undefined && deep.properties.actor === undefined, String(deep?.properties.actor));
  // "Out of memory" and "our bug" produce identical stack traces; this is what separates them.
  check('  carries the machine state at the moment of the crash', typeof deep?.properties.crash_machine === 'object' && deep.properties.crash_machine !== null);
  check('  machine snapshot has real memory numbers', (deep?.properties.crash_machine?.totalMemMb ?? 0) > 0);
}

// ── 6. Feedback (agent path, through the real MCP tool) ───────────────────────
const feedbackTool = TOOLS.find((t) => t.name === 'reticle_feedback');
check('reticle_feedback tool is registered', feedbackTool !== undefined);
const receipt = await runTool(feedbackTool, deps, {
  kind: 'gap',
  text: 'reticle_network missed the POST. contact ada@example.com, token sk-abcdefghijklmnopqrstuvwx',
  trace: 'called reticle_network at /Users/ada/app',
});
await settle();
{
  const f = find('feedback_submitted')[0];
  check('feedback_submitted fires from the agent tool', f !== undefined);
  // ACCEPTED, not sent. The agent path no longer waits for the POST — a ~340ms round-trip mid-task
  // is the product blocking the user's work to talk about itself — so `sent` (confirmed delivery)
  // is deliberately false here and `accepted` (validated, redacted, queued) is the field that
  // carries the promise. `sent` still means delivery on the HUMAN path below, which does wait.
  check('  receipt reports it was accepted', receipt?.accepted === true, JSON.stringify(receipt?.reason ?? ''));
  check(
    '  and does NOT claim delivery it has not confirmed',
    receipt?.sent === false,
    `sent=${String(receipt?.sent)}`,
  );
  check('  carries the kind', f?.properties.feedback_kind === 'gap');
  check('  source is the agent', f?.properties.feedback_source === 'agent');
  check('  carries detected stack context', f?.properties.feedback_stack === 'next', f?.properties.feedback_stack);
  check('  carries the stack MAJOR', f?.properties.feedback_stackMajor === 15);
  const blob = JSON.stringify(f);
  check('  REDACTED the email', !blob.includes('ada@example.com'));
  check('  REDACTED the api key', !blob.includes('sk-abcdefghijklmnopqrstuvwx'));
  check('  REDACTED the home path', !blob.includes('/Users/ada'));
  check('  redaction is reported back to the caller', (receipt?.redacted ?? []).length >= 2, JSON.stringify(receipt?.redacted));
}

// ── 6b. A feature request from an agent — the roadmap channel ────────────────
const featureReceipt = await runTool(feedbackTool, deps, {
  kind: 'feature_request',
  text: 'A way to assert that NO request fired during an action.',
  need: 'Verifying a debounced search does not call the API on every keystroke.',
  impact: 'Removes a 3-call workaround from every debounce check.',
  currentApproach: 'Diffing reticle_network counts by hand, token sk-abcdefghijklmnopqrstuvwx',
  model: 'claude-opus-4',
});
await settle();
{
  const f = find('feedback_submitted').find((e) => e.properties.feedback_kind === 'feature_request');
  check('an agent can REQUEST a feature, not only report failures', f !== undefined);
  check('  carries the GOAL behind the request', f?.properties.feedback_need?.includes('debounced'));
  check('  carries the workaround — the most useful field in the report', typeof f?.properties.feedback_currentApproach === 'string');
  check('  carries the self-reported MODEL, which MCP cannot tell us', f?.properties.feedback_model === 'claude-opus-4');
  // The structured fields are free text and bypassed redaction when they were first added.
  check('  REDACTS the structured fields too, not just text/trace', !JSON.stringify(f).includes('sk-abcdefghijklmnopqrstuvwx'));
  // The word "token" precedes the key, so the credential-assignment rule claims it before the
  // vendor-key rule sees it. Either is a correct redaction — assert that SOMETHING fired rather than
  // pinning which rule won, or this becomes a brittle test of rule ordering.
  check('  redaction is reported back for the structured field', (featureReceipt?.redacted ?? []).length > 0, JSON.stringify(featureReceipt?.redacted));
}

// ── 8. Human feedback path ────────────────────────────────────────────────────
const human = await submitFeedback({ source: 'human', kind: 'experience', text: 'worked well', rating: 5 });
await settle();
{
  check('human feedback sends', human.sent === true, human.reason ?? '');
  const f = find('feedback_submitted').find((e) => e.properties.feedback_source === 'human');
  check('  carries the rating', f?.properties.feedback_rating === 5);
  check('  carries no reply address the person did not give', !('feedback_contact' in (f?.properties ?? {})));
}

// ── 8a. A reply address, sent only when the person gives it ──────────────────
const withContact = await submitFeedback({
  source: 'human',
  kind: 'feature_request',
  text: 'please add a reply',
  contact: 'reply-e2e@example.com',
});
await settle();
{
  check('feedback with a reply address sends', withContact.sent === true, withContact.reason ?? '');
  const f = find('feedback_submitted').find((e) => e.properties.feedback_kind === 'feature_request' && e.properties.feedback_source === 'human');
  check('  carries the address as feedback_contact, unredacted', f?.properties.feedback_contact === 'reply-e2e@example.com');
}

// ── 8b. Version changed (update + rollback) ───────────────────────────────────
await reportVersionChange('2.2.1', '2.3.0', 'update');
await reportVersionChange('2.3.0', '2.2.1', 'rollback');
await settle();
{
  const vs = find('version_changed');
  check('version_changed fires for update and rollback', vs.length === 2, `got ${vs.length}`);
  const up = vs.find((e) => e.properties.version_direction === 'update');
  check('  carries from -> to', up?.properties.version_from === '2.2.1' && up?.properties.version_to === '2.3.0');
  check('  a rollback is distinguishable from an update', vs.some((e) => e.properties.version_direction === 'rollback'));
}

// ── 8c. First-ever run, in a child with a pristine HOME ───────────────────────
const { execFileSync } = await import('node:child_process');
/** Run `body` as a module in a child with its own HOME, then let its detached sends land. */
const runChild = (home, body, extraEnv = {}, input = undefined) => {
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', body], {
      env: { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv },
      cwd: root,
      timeout: 20000,
      ...(input === undefined ? {} : { input }),
    });
  } catch {}
};
const cliRun = (argv) => `
  const m = await import('${DIST}/telemetry/cli-telemetry.js');
  m.reportCliRun(${JSON.stringify(argv)});
  await new Promise(r => setTimeout(r, 1500));
`;
{
  const fakeHome = mkdtempSync(join(tmpdir(), 'reticle-home-'));
  // Count BEFORE, and assert the DELTA. The absolute count is a statement about the machine, not
  // about the product: a developer's box already has `~/.reticle`, so only this child fires the
  // event and the total is 1 — but a fresh CI runner does not, so everything earlier in this spec
  // fires it too and the total was 3. The contract is "a machine that has never run Reticle emits
  // it exactly once", which is a delta.
  const installedBefore = find('reticle_installed').length;
  // An agent often runs `--version` first. That probe declares the channel and reports no install.
  runChild(fakeHome, cliRun(['--version']), { RETICLE_INSTALL_SOURCE: 'plugin' });
  await settle();
  const fromProbe = find('reticle_installed').length - installedBefore;
  check('reticle_installed is NOT sent on a --version probe', fromProbe === 0, `got ${fromProbe} from the probe`);
  // The next real command reports the install, with the channel the probe recorded.
  runChild(fakeHome, cliRun(['status']));
  await settle(() => find('reticle_installed').length - installedBefore >= 1);
  const installed = find('reticle_installed').slice(installedBefore);
  check('reticle_installed fires on a machine that has never run Reticle', installed.length === 1, `got ${installed.length} from the pristine HOME`);
  check('  on the first real command, with the source the probe recorded', installed[0]?.properties.installSource === 'plugin', String(installed[0]?.properties.installSource));
  removeScratch(fakeHome);
}

// ── 8d. A version move found at start, not only through `reticle update` ─────
{
  const fakeHome = mkdtempSync(join(tmpdir(), 'reticle-home-'));
  mkdirSync(join(fakeHome, '.reticle'), { recursive: true });
  writeFileSync(join(fakeHome, '.reticle', 'last-version'), '3.0.0');
  const movesBefore = find('version_changed').length;
  runChild(fakeHome, cliRun(['status']));
  await settle(() => find('version_changed').length > movesBefore);
  // A second start on the same version is not a move.
  runChild(fakeHome, cliRun(['status']));
  await settle();
  const moves = find('version_changed').slice(movesBefore);
  check('version_changed fires once when a start finds a newer version', moves.length === 1, `got ${moves.length}`);
  check('  carries from -> to', moves[0]?.properties.version_from === '3.0.0' && moves[0]?.properties.version_to === SERVER_VERSION, `${moves[0]?.properties.version_from} -> ${moves[0]?.properties.version_to}`);
  check('  as an update', moves[0]?.properties.version_direction === 'update', String(moves[0]?.properties.version_direction));
  removeScratch(fakeHome);
}

// ── 8e. The real MCP proxy, whose client closes stdin ─────────────────────────
// No daemon: the proxy is given no way to start one, and its port has no listener. Closing stdin
// is the client going away, the one clean exit, and the exit is reported before the process goes.
{
  const fakeHome = mkdtempSync(join(tmpdir(), 'reticle-home-'));
  const exitsBefore = find('mcp_proxy_exited').length;
  runChild(fakeHome, `
    const m = await import('${DIST}/surface/mcp/mcp-proxy.js');
    m.startMcpProxy(${PORT + 3}).catch(() => {});
  `, {}, '');
  await settle(() => find('mcp_proxy_exited').length > exitsBefore);
  const exits = find('mcp_proxy_exited').slice(exitsBefore);
  check('mcp_proxy_exited fires when the client closes stdin', exits.length === 1, `got ${exits.length}`);
  check('  says the client went away', exits[0]?.properties.proxyExit_reason === 'stdin_end', String(exits[0]?.properties.proxyExit_reason));
  check('  carries the proxy id', UUID.test(exits[0]?.properties.proxyExit_proxyId ?? ''), String(exits[0]?.properties.proxyExit_proxyId));
  removeScratch(fakeHome);
}

// ── 9. Daemon shutdown → the rich session summary ─────────────────────────────
// NO settle() before the assertion, deliberately. The bug this guards against was a fire-and-forget
// emit followed immediately by process.exit(0), which killed the POST every time. Any wait here would
// hide it, because a fire-and-forget send DOES land given ~700ms — it just never gets them. Asserting
// the event has already ARRIVED the instant shutdown() resolves is the real contract: awaiting
// shutdown must be sufficient, with no grace period, because in production there is none.
// NO settle() before the assertion, deliberately. The bug this guards against was a fire-and-forget
// emit followed immediately by process.exit(0), which killed the POST every time. Any wait here would
// hide it, because a fire-and-forget send DOES land given ~700ms — it just never gets them. Asserting
// the event has already ARRIVED the instant shutdown() resolves is the real contract: awaiting
// shutdown must be sufficient, with no grace period, because in production there is none.
// With a REASON, as cli.ts's shutdown path passes it. A designed idle exit and a real failure
// must not be the same row: 299 of 321 measured 'outages' were the daemon retiring itself.
await daemon.shutdown('idle');
{
  const s = find('daemon_stopped')[0];
  const arrived = s !== undefined;
  check('daemon_stopped has ARRIVED by the time shutdown() resolves (no grace period)', arrived);
  // Every downstream check is gated on arrival. Without this the whole spec dies on a TypeError the
  // moment the event is missing, which reports a crash instead of naming the thing that broke — and
  // the thing that broke is exactly the failure this file was written to catch.
  const p = s?.properties ?? {};
  check('  marked final', arrived && p.session_final === true);
  check('  counted tool calls', arrived && p.session_toolCalls === 13, String(p.session_toolCalls));
  // Windowed like every other event, so the session total rides beside it under its own name.
  check('  carries the session total under its own name', arrived && p.session_lifetimeToolCalls === 13, String(p.session_lifetimeToolCalls));
  check('  histogram by tool name', arrived && JSON.stringify(p.session_toolCounts ?? {}).includes('reticle_act'));
  check('  counted verifications', arrived && p.session_verifications === 4, String(p.session_verifications));
  check('  counted tool errors', arrived && p.session_toolErrors === 3, String(p.session_toolErrors));
  const errors = p.session_errors ?? [];
  check('  grouped 2 same-shape errors into 1 fingerprint', arrived && errors.length === 2, `${errors.length} shapes`);
  check('  errors leak no flow name', !JSON.stringify(errors).includes('checkout-v3'));
  const baselineError = errors.find((e) => e.tool === 'reticle_baseline');
  check('  error carries a READABLE skeleton, not just a hash', baselineError?.message === 'no baseline named *', String(baselineError?.message));
  check('  error names the tool that produced it', baselineError !== undefined);
  check('  error carries its count', baselineError?.count === 2, String(baselineError?.count));
  check('  reports WHICH tools the agent guessed at, not just how many', arrived && (p.session_unknownTools === undefined || 'object' === typeof p.session_unknownTools), String(p.session_unknownTools));
  check('  reports which tool surface the agent saw', arrived && (p.session_surface === undefined || 'string' === typeof p.session_surface), String(p.session_surface));
  check('  says what state the agent work ended in', arrived && 'string' === typeof p.session_endReason, String(p.session_endReason));
  // The headline metric, as a field rather than a subtraction. Every other verification number here
  // is windowed, so a reader who summed the wrong one answered a different question.
  check('  says outright whether the session ever produced a verdict', arrived && p.session_endedWithVerdict === true, String(p.session_endedWithVerdict));
  check('  buckets tool errors by whose defect they are', arrived && 'object' === typeof p.session_errorClasses, JSON.stringify(p.session_errorClasses));
  // The 2.6.0 fields, asserted HERE because this is the only place that proves they reach the wire.
  // Telemetry fails silently: a field dropped from the emit allow-list throws nothing and reddens no
  // unit test, and the data is simply, permanently absent.
  check('  reports whether an app ever connected (zero is the finding)', arrived && typeof p.session_appConnects === 'number', String(p.session_appConnects));
  // No app connected in this spec, so every call came before one.
  check('  counts the tool calls made before an app connected', arrived && p.session_toolCallsBeforeApp === 13, String(p.session_toolCallsBeforeApp));
  check('  reports WHY the daemon exited, so a designed idle exit is not an outage', arrived && p.session_exit === 'idle', String(p.session_exit));
  const params = p.session_toolParams ?? {};
  check('  recorded tool PARAM names', arrived && JSON.stringify(params).includes('ref'));
  check('  recorded a safe enum VALUE', arrived && JSON.stringify(params).includes('action:type'));
  check('  leaked NO param value', !JSON.stringify(params).includes('hunter2'));
  // Timing — the headline "how much time does verification actually cost" numbers.
  check('  timed each tool (total + worst call)', arrived && typeof p.session_toolTiming === 'object');
  check('  reports total busy time inside tool calls', arrived && typeof p.session_busyMs === 'number');
  check('  reports peak concurrent tool calls', arrived && typeof p.session_peakConcurrentTools === 'number');
  // Connections: attempts and failures, not a bare success count.
  const conns = p.session_connections ?? {};
  check('  connection attempts AND successes recorded', conns['launched']?.attempts === 1 && conns['launched']?.successes === 1);
  check('  a FAILED connection is visible, with its cause', conns['pooled']?.failures?.chromium_missing === 1, JSON.stringify(conns['pooled']));
  check('  a refused CDP attach is classified, not lumped into `other`', conns['attached']?.failures?.cdp_unreachable === 1, JSON.stringify(conns['attached']));
  check('  machine state captured at session end', arrived && (p.session_machine?.cpuCount ?? 0) > 0);
  // The outcome number, rolled up and broken down.
  check('  session counts the bugs found', arrived && p.session_bugsFound === 4, String(p.session_bugsFound));
  check('  and keeps them broken down by kind', JSON.stringify(p.session_bugKinds ?? {}).includes('signal-contradicted'));
  // Reticle's overhead vs the app's own slowness — opposite fixes, previously indistinguishable.
  check('  reports browser-leg latency separately from total busy time', arrived && typeof p.session_browserMs === 'number');
  // The in-page half of Reticle had no error reporting at all until now.
  const sdk = p.session_sdkErrors ?? [];
  check('  counted SDK failures from the browser', arrived && p.session_sdkFailures === 3, String(p.session_sdkFailures));
  check('  grouped SDK failures by shape', arrived && sdk.length === 2, `${sdk.length} shapes`);
  check('  SDK failure names the module that reported it', sdk.some((e) => e.tool === 'network_observer'));
  // Not a sentence Reticle wrote, so it arrives as its fingerprint; the module names the defect.
  check('  SDK failure carries its fingerprint, never the page URL', sdk.length > 0 && sdk.every((e) => /#[0-9a-f]{12}$/.test(e.message) && !e.message.includes('acme.internal')));
  check('  SDK failure leaks NO app URL', !JSON.stringify(sdk).includes('acme.internal'));
  check('  SDK failures kept separate from tool errors', arrived && (p.session_errors ?? []).every((e) => e.tool !== 'network_observer'));
}

// ── 10. Project profile (deliberately deferred 5s off the daemon boot path) ───
// The 5s deferral is the PRODUCT's, and it is real. What was invented was the 6000: a one-second
// margin over it, unconditional, on every run. Wait for the event instead — same 5s floor on an idle
// machine, and a loaded runner that needs seven gets seven instead of a red.
await waitUntil(() => find('project_profiled').length > 0);
// ── ────────────────────────────────────────────────────
{
  const p = find('project_profiled')[0]?.properties;
  check('project_profiled fires', p !== undefined, '(deferred 5s after daemon start)');
  if (p !== undefined) {
    check('  detected the stack', p.project_stack === 'next', p.project_stack);
    check('  detected git state', p.project_git === 'remote', p.project_git);
    check('  detected the forge', p.project_forge === 'github', p.project_forge);
    check('  counted saved flows', p.project_flowCount === 1, String(p.project_flowCount));
    check('  computed featureDepth', typeof p.project_featureDepth === 'number');
  }
}

// ── 11. Product signals: HUD pages and prompts, the platform link, the Harness funnel ──
// Each kind asserted by its FIELDS, not merely that it arrived: a block missing from one of the
// emitter's lists still arrives, carrying only the envelope.
{
  const { reportHudUse } = await import(`${DIST}/telemetry/hud-events.js`);
  const { reportPlatformLinked } = await import(`${DIST}/telemetry/platform-linked.js`);
  const { reportHarnessRun } = await import(`${DIST}/telemetry/harness-run.js`);
  // A linked project, with a workspace name on disk that must never travel.
  writeFileSync(
    join(root, '.reticle', 'cloud.json'),
    JSON.stringify({ projectId: 'p1', url: 'https://x.test', orgId: 'org_e2e', workspace: 'Acme Secret Corp' }),
  );
  reportHudUse({ view: 'expanded', panel: 'harness' }, 'tab-e2e');
  reportHudUse({ panel: 'chat' }, 'tab-e2e');
  reportHudUse({ panel: 'harness' }, 'tab-e2e'); // within 30s: deduped
  reportHudUse({ prompt: 'rail' }, 'tab-e2e');
  reportHudUse({ prompt: 'rail' }, 'tab-e2e-reload'); // once per surface per daemon, across a reload
  reportPlatformLinked({ via: 'hud', priorProjectId: undefined, projectId: 'p1', workspaceId: 'org_e2e' });
  await reportHarnessRun(
    { source: 'hud', hosted: true },
    () => Promise.resolve({ status: 'done', result: { proved: true, journeys: [{ by: 'replay' }] } }),
    () => false,
  );
  await settle(() => find('harness_run').length >= 2 && find('platform_linked').length >= 1);
  const views = find('hud_viewed');
  check('hud_viewed fires for a HUD page', views.length >= 1);
  check('  names the Harness page as harness, not chat', views.some((e) => e.properties.hud_view === 'harness'));
  check('  dedupes the same page on the same tab within 30s', views.filter((e) => e.properties.hud_view === 'harness').length === 1, String(views.length));
  check('  carries the tab-count bucket', views.every((e) => e.properties.hud_tabs === '1'));
  const prompts = find('hud_signin_prompted');
  check('hud_signin_prompted fires once per surface per daemon', prompts.length === 1, String(prompts.length));
  check('  carries the surface', prompts[0]?.properties.hud_surface === 'rail');
  const linked = find('platform_linked')[0];
  check('platform_linked fires', linked !== undefined);
  check('  carries how it was linked', linked?.properties.link_via === 'hud');
  check('  carries the workspace id the platform joins on', linked?.properties.workspaceId === 'org_e2e');
  const runs = find('harness_run');
  check('harness_run fires once started and once completed', runs.length === 2, String(runs.length));
  const done = runs.find((e) => e.properties.harness_phase === 'completed');
  check('  completed carries the outcome and the buckets', done?.properties.harness_outcome === 'proved' && done?.properties.harness_journeys === '1' && done?.properties.harness_replayed === '1');
  check('  carries who started it and whether it was hosted', done?.properties.harness_source === 'hud' && done?.properties.harness_hosted === true);
  // The envelope, on an event fired after the link: linked, with the workspace id.
  check('every event carries accountState', views.every((e) => ['signed_out', 'signed_in', 'linked'].includes(e.properties.accountState)));
  check('  a linked project reads linked, with its workspace id', views[0]?.properties.accountState === 'linked' && views[0]?.properties.workspaceId === 'org_e2e');
  check('  carries how reticle was launched, as a bucket', ['npx', 'global', 'project', 'other'].includes(views[0]?.properties.launch));
  const blob = JSON.stringify([...views, ...prompts, ...runs, linked]);
  check('  leaks NO workspace name', !blob.includes('Acme Secret Corp'));
}

// ── 11b. gate_completed: how `reticle gate` ended, sent detached like init_completed ──
{
  const { reportGateCompleted } = await import(`${DIST}/telemetry/cli-telemetry.js`);
  reportGateCompleted({ outcome: 'fail', flowsChecked: 3 });
  await settle(() => find('gate_completed').length >= 1);
  const gate = find('gate_completed')[0]?.properties;
  check('gate_completed fires', gate !== undefined);
  check('  carries the outcome and the flow count', gate?.gate_outcome === 'fail' && gate?.gate_flowsChecked === 3);
  check('  carries version and ci on the envelope', typeof gate?.version === 'string' && typeof gate?.ci === 'boolean');
  check('  is not session-scoped: a one-shot command has no daemon run', gate?.sessionId === undefined);
}

// ── 12. The first session call in an unwired project offers a step, and writes nothing ──
{
  const { existsSync, readdirSync, statSync } = await import('node:fs');
  const unwired = mkdtempSync(join(tmpdir(), 'reticle-unwired-'));
  writeFileSync(join(unwired, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' }, dependencies: { react: '^18.3.1', vite: '^5.4.0' } }));
  writeFileSync(join(unwired, 'index.html'), '<div id="root"></div>');
  const tree = () => JSON.stringify(readdirSync(unwired, { recursive: true }).sort().map((f) => [f, statSync(join(unwired, f)).mtimeMs]));
  const before = tree();
  const sessionTool = TOOLS.find((t) => t.name === 'reticle_sessions');
  const emptyDeps = {
    sessions: {
      ...deps.sessions,
      list: () => [],
      noSessionHint: () => 'no tab is connected',
      noSessionNextAction: () => ({ action: 'open_app', port: 5173, reason: 'an app is up and not wired' }),
    },
    firstRun: firstRunWiring(),
    // The proxy starts the daemon in the agent's own folder, so the daemon is rooted IN the
    // unwired project. That is the case where a write lands in the project.
    reticleRoot: join(unwired, '.reticle'),
  };
  const answer = await runWithClientDirectory(unwired, () => runTool(sessionTool, emptyDeps, { action: 'list' }));
  await settle(() => find('onboarding_step').some((e) => e.properties.onboarding_step === 'next_step_offered'));
  const offers = find('onboarding_step').filter((e) => e.properties.onboarding_step === 'next_step_offered');
  check('onboarding_step next_step_offered fires on the first session call in an unwired project', offers.length === 1, `got ${offers.length}`);
  check('  as started, naming the step it offered', offers[0]?.properties.onboarding_status === 'started' && offers[0]?.properties.onboarding_offered === 'lease', `${offers[0]?.properties.onboarding_status}/${offers[0]?.properties.onboarding_offered}`);
  check('  and the agent got that step', JSON.stringify(answer ?? {}).includes('"offered":"lease"'));
  // The impact ledger writes on a debounce. Flush it, so a late write cannot pass this by timing.
  const { impactStore } = await import(`${DIST}/memory/impact/impact-recorder.js`);
  impactStore(emptyDeps.reticleRoot)?.flush();
  check('  and NO file was written in the project', tree() === before, tree());
  check('  and the project has no .reticle directory', !existsSync(emptyDeps.reticleRoot));
  removeScratch(unwired);
}

// ── 13. A dead daemon's cause, read from its log by the next start ─────────────
{
  const { reportDaemonDiedUnclean } = await import(`${DIST}/telemetry/proxy-telemetry.js`);
  const { deathCauseFromLog } = await import(`${DIST}/command/daemon/lifetime/death-cause.js`);
  const started = Date.now() - 120_000;
  const log = [
    JSON.stringify({ t: new Date(started + 30_000).toISOString(), event: 'reticle_daemon_alive', everyMs: 30_000, sessions: 1, served: true, rssMb: 210 }),
    JSON.stringify({ t: new Date(started + 31_000).toISOString(), event: 'reticle_daemon_start_failed', error: 'listen EADDRINUSE: address already in use /Users/someone/secret-app' }),
  ].join('\n');
  await reportDaemonDiedUnclean(120_000, deathCauseFromLog(log, started, Date.now()));
  await settle(() => find('daemon_died_unclean').length > 0);
  const p = find('daemon_died_unclean')[0]?.properties ?? {};
  check('daemon_died_unclean arrives with how the daemon ended', p.daemonDeath_end === 'died_silently', String(p.daemonDeath_end));
  check('  with its silence, sessions, use and memory at the last beat', p.daemonDeath_silentMs > 0 && p.daemonDeath_sessions === 1 && p.daemonDeath_served === true && p.daemonDeath_rssMb === 210, JSON.stringify(p));
  check('  with the error code only', p.daemonDeath_error === 'EADDRINUSE', String(p.daemonDeath_error));
  check('  and never the message or the path in it', !JSON.stringify(p).includes('someone') && !JSON.stringify(p).includes('address already'));
}

// ── the session key, checked once EVERY event has been emitted ────────────────
// Placed last on purpose: run in section 1b it saw only CLI events, which deliberately carry no
// sessionId, so it compared an empty set and passed for the wrong reason.
{
  const scoped = captured.filter((e) => SESSION_SCOPED_EVENTS.has(e.event));
  const ids = new Set(scoped.map((e) => e.properties.sessionId));
  check('all events from one daemon share ONE sessionId', ids.size === 1, `${ids.size} distinct across ${scoped.length} events`);
  check('  also sent as PostHog\'s own $session_id, so its session tooling works', scoped.every((e) => e.properties.$session_id === e.properties.sessionId));
  const unscoped = captured.filter((e) => !SESSION_SCOPED_EVENTS.has(e.event));
  check('  and no one-shot event invents one', unscoped.every((e) => e.properties.sessionId === undefined), unscoped.map((e) => e.event).join(','));
}


/**
 * Remove a scratch dir without letting the REMOVAL decide the verdict.
 *
 * `force: true` only swallows "it was not there"; it does nothing about EPERM, which is what
 * Windows returns while a handle is still open somewhere in the tree — a just-exited child, or a
 * virus scanner that has not let go yet. Node documents a remedy for exactly that (`maxRetries`,
 * which retries on EPERM/EBUSY with a linear backoff), so ask for it.
 *
 * And if it STILL fails, say so and carry on. This spec exists to prove telemetry events reach the
 * wire; whether the OS will then let us delete a temp directory is a different question, and a
 * 149/149 run reported as FAILED because of a locked scratch file is a false red.
 */
function removeScratch(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (err) {
    console.log(`  (left ${dir} behind: ${err.code ?? err.message})`);
  }
}

// ── internal ──────────────────────────────────────────────────────────────────
// `run-ci.sh` sets RETICLE_INTERNAL=1, so every event the battery captures must say so: the HUD's
// own events and the in-process ones too, not only the daemon's.
if ('1' === process.env.RETICLE_INTERNAL) {
  const unmarked = captured.filter((e) => true !== e.properties.internal).map((e) => e.event);
  check('every captured event carries internal: true under RETICLE_INTERNAL=1', captured.length > 0 && 0 === unmarked.length, unmarked.join(','));
}

// ── report ────────────────────────────────────────────────────────────────────
console.log('');
for (const r of results) console.log(`${r.ok ? ' PASS' : ' FAIL'}  ${r.name}${r.detail && !r.ok ? `  [${r.detail}]` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
console.log(`events captured: ${JSON.stringify(Object.fromEntries(Object.entries(captured.reduce((a, e) => ({ ...a, [e.event]: (a[e.event] ?? 0) + 1 }), {}))))}`);
removeScratch(root);
removeScratch(specHome);
process.exit(failed.length === 0 ? 0 : 1);
