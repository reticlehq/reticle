// Field false verdicts (#2449): each class an agent reported from the field, beside a control.
//
// The observe suite has scored 100% since June, so it can no longer show a verdict that got worse.
// Each case here is a false verdict that a release shipped and a later release fixed. A case must
// fail on the release before its fix, and pass after it. Each class has a control that a correct
// Reticle must NOT refuse, so a change that refuses too much shows as a miss too.
//
//   covered (#2436, fixed in 3.10.11): a dialog covers a button. The click must not reach the app.
//   below-fold (#2317, control): a fixed bar covers a button until it is scrolled. The click passes.
//   typed-secret (#2430, fixed in 3.10.10): a password typed key by key is not in the flow file.
//   typed-name (control): a name typed the same way is in the flow file.
//   blocked-write (#2437, fixed in 3.10.11): a drive whose write failed at the network level is not
//     auto-saved as a flow when the session ends. Its replay would send the write for real.
//   sent-write (control): a drive whose write went through is auto-saved.
//
// Not here: the guessed tab (#2426). The resolver picks a tab by itself only when one heartbeat is
// clearly fresher, and two tabs of this harness heartbeat together, so the release before the fix
// refused too. A case that cannot fail measures nothing. It stays a unit test (verdict-guessed-tab).
//
// Writes bench/raw/field-verdicts.json. The gate fails when any case is wrong.
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ReticleAdapter } from './adapters.mjs';
import { measure } from './tokenizer.mjs';

const BASE = process.env.BENCH_URL ?? 'http://localhost:4312/';
// The fixture view is opt-in, so the observe suite's pages do not change (fixture-views.ts).
const URL = `${BASE}${BASE.includes('?') ? '&' : '?'}fixture-views=1`;
// Made up for the test, as in server typed-secret.test.ts.
const TYPED = 'fictional-bench-password';
const NAME = 'Ada Field';
const FLOW = 'field-verdicts-typed';
const ACT_TIMEOUT_MS = 6000;
/** Where a session saves its drives: the daemon's folder, or the folder of an origin no project claims. */
const FLOW_ROOTS = [
  join(process.env.BENCH_RETICLE_CWD ?? process.cwd(), '.reticle'),
  join(homedir(), '.reticle', 'unmatched'),
];

const parse = (text) => {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
};

/** The text of the element with this test id, as the page shows it now. */
async function textOf(a, testid) {
  const r = await a.c.callTool('reticle_query', { by: 'testid', value: testid });
  return String(r.text ?? '');
}

/** One act_and_wait click, and what it said. A refusal is an answer too: it is not a `yes`. */
async function clickUntil(a, testid, text) {
  const q = await a._refByTestid(testid);
  if (!q.ref) {
    return { verified: 'no-ref', refused: false, detail: `no ref for ${testid}` };
  }
  let r;
  try {
    r = await a.c.callTool('reticle_act_and_wait', {
      ref: q.ref,
      action: 'click',
      until: { kind: 'text', contains: text },
      timeout_ms: ACT_TIMEOUT_MS,
    });
  } catch (error) {
    // The client raises a refused call. A refusal is an answer: the action was not sent.
    const said = String(error?.message ?? error);
    return {
      verified: 'refused',
      refused: true,
      detail: said.slice(0, 240),
      // What the answer costs the agent to read. bench-all needs a token figure from every pass.
      tokens: measure(said).tokens_o200k,
    };
  }
  const body = parse(r.text);
  return {
    verified: String(body.verified ?? (r.isError ? 'refused' : 'unknown')),
    refused: true === r.isError || body.verified === undefined,
    detail: String(body.because ?? body.error ?? r.text ?? '').slice(0, 240),
    tokens: measure(String(r.text ?? '')).tokens_o200k,
  };
}

/** Every flow file under the folders a session saves drives in. */
function flowFiles() {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 4 || !existsSync(dir)) {
      return;
    }
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path, depth + 1);
      } else if (name.endsWith('.json') && path.includes(`${join('', 'flows')}`)) {
        out.push(path);
      }
    }
  };
  FLOW_ROOTS.forEach((root) => walk(root, 0));
  return out;
}

/**
 * Drive one write in a session of its own, end the session, and say whether the end of the session
 * saved a flow that clicks `testid`. Its own session, because a blocked write keeps its whole
 * journey out of the save, and the control must not be dropped with it.
 */
// The blocked-write case is judged only on a drive whose click verdict is `yes`: before the fix
// (#2437) such a drive was auto-saved, and that is what the case must catch. A drive whose verdict
// came back `unknown` is never saved, fixed or not, so judging it would let the case pass on the
// release with the defect. In CI the bench app's own churn sometimes closed the window early
// ("unknown"), so the drive is retried until its precondition holds. The attempts are recorded.
const PRECONDITION_TRIES = 3;

async function driveWriteAndEnd(testid, text) {
  let last;
  for (let attempt = 1; attempt <= PRECONDITION_TRIES; attempt += 1) {
    last = { ...(await driveWriteAndEndOnce(testid, text)), attempts: attempt };
    if ('yes' === last.click.verified) {
      break;
    }
  }
  return last;
}

async function driveWriteAndEndOnce(testid, text) {
  const before = new Set(flowFiles());
  const b = new ReticleAdapter(URL);
  await b.start();
  let click;
  try {
    await b.login();
    await b.clickTestid('nav-field-verdicts');
    await b._waitForTestid(testid);
    click = await clickUntil(b, testid, text);
  } finally {
    await b.stop();
  }
  const fresh = flowFiles().filter((path) => !before.has(path));
  const saved = fresh.filter((path) => readFileSync(path, 'utf8').includes(testid));
  // Leave nothing behind: the next run must not find this run's flows.
  fresh.forEach((path) => rmSync(path, { force: true }));
  return { click, autoSaved: saved.length };
}

async function typeInto(a, testid, text) {
  const q = await a._refByTestid(testid);
  if (q.ref) {
    await a.c.callTool('reticle_act', { ref: q.ref, action: 'type', args: { text } });
  }
}

// A crash must not leave the last run's result for the gate to read as this run's.
const RESULT = 'bench/raw/field-verdicts.json';
rmSync(RESULT, { force: true });

const a = new ReticleAdapter(URL);
await a.start();
const cases = [];
try {
  await a.login();
  await a.clickTestid('nav-field-verdicts');
  await a._waitForTestid('fv-covered');

  // covered: the defect. Correct = the button never got the click, and the verdict is not yes.
  const covered = await clickUntil(a, 'fv-covered', 'Signed: 1');
  const coveredCount = await textOf(a, 'fv-covered-count');
  cases.push({
    class: 'covered-click',
    kind: 'real',
    issue: 2436,
    expected: 'the click does not reach the covered button, and the verdict is not yes',
    observed: { ...covered, count: coveredCount },
    correct: 'yes' !== covered.verified && coveredCount.includes('Signed: 0'),
  });

  // below-fold: the control. Correct = yes, and the click landed.
  const below = await clickUntil(a, 'fv-below', 'Saved: 1');
  const belowCount = await textOf(a, 'fv-below-count');
  cases.push({
    class: 'covered-click',
    kind: 'control',
    issue: 2317,
    expected: 'a button that scrolls clear of a fixed bar is clicked, and the verdict is yes',
    observed: { ...below, count: belowCount },
    correct: 'yes' === below.verified && belowCount.includes('Saved: 1'),
  });

  // typed-secret and typed-name: one recording types both, and the saved file is read.
  await a.c.callTool('reticle_record', { action: 'start', recordingName: FLOW });
  await typeInto(a, 'fv-name', NAME);
  await typeInto(a, 'fv-password', TYPED);
  await a.c.callTool('reticle_record', { action: 'stop', recordingName: FLOW });
  const saved = parse((await a.c.callTool('reticle_flow_save', { flowName: FLOW })).text);
  let file = '';
  try {
    file = readFileSync(String(saved.path ?? ''), 'utf8');
    // The daemon can file a flow outside its own folder (an origin no project claims). Leave nothing.
    rmSync(String(saved.path), { force: true });
  } catch {
    file = '';
  }
  const recorded = '' !== file;
  cases.push({
    class: 'typed-secret',
    kind: 'real',
    issue: 2430,
    expected: 'a password typed into the flow is not in the saved file',
    observed: { recorded, path: saved.path ?? null },
    correct: recorded && !file.includes(TYPED),
  });
  cases.push({
    class: 'typed-secret',
    kind: 'control',
    issue: 2430,
    expected: 'a name typed into the flow is in the saved file',
    observed: { recorded },
    correct: recorded && file.includes(NAME),
  });
} finally {
  await a.stop();
}

const blocked = await driveWriteAndEnd('fv-save-blocked', 'Draft not saved');
cases.push({
  class: 'blocked-write',
  kind: 'real',
  issue: 2437,
  expected: 'a drive whose write failed at the network level is not auto-saved as a flow',
  observed: blocked,
  correct: 'yes' === blocked.click.verified && 0 === blocked.autoSaved,
});
const sent = await driveWriteAndEnd('fv-save-sent', 'Draft sent');
cases.push({
  class: 'blocked-write',
  kind: 'control',
  issue: 2437,
  expected: 'a drive whose write went through is auto-saved as a flow',
  observed: sent,
  correct: 'yes' === sent.click.verified && 0 < sent.autoSaved,
});

const byClass = {};
for (const c of cases) {
  const row = (byClass[c.class] ??= { cases: 0, correct: 0 });
  row.cases += 1;
  row.correct += c.correct ? 1 : 0;
}
const correct = cases.filter((c) => c.correct).length;
const summary = {
  dimension: 'Field false verdicts — each fixed field defect beside a control',
  cases,
  per_class: Object.fromEntries(
    Object.entries(byClass).map(([k, v]) => [k, { ...v, accuracy: v.correct / v.cases }]),
  ),
  correct,
  total: cases.length,
  // The tokens of the verdict answers the cases read: the cost of the check, and the evidence that
  // the pass measured something (pass-artifact.mjs).
  verdict_tokens: cases.reduce(
    (n, c) => n + (c.observed?.tokens ?? 0) + (c.observed?.click?.tokens ?? 0),
    0,
  ),
  accuracy: 0 === cases.length ? 0 : correct / cases.length,
};
writeFileSync(RESULT, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
if (correct !== cases.length) {
  process.exitCode = 1;
}
