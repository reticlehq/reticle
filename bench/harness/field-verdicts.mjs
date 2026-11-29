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
//
// Not here: the guessed tab (#2426). The resolver picks a tab by itself only when one heartbeat is
// clearly fresher, and two tabs of this harness heartbeat together, so the release before the fix
// refused too. A case that cannot fail measures nothing. It stays a unit test (verdict-guessed-tab).
//
// Writes bench/raw/field-verdicts.json. The gate fails when any case is wrong.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { ReticleAdapter } from './adapters.mjs';

const BASE = process.env.BENCH_URL ?? 'http://localhost:4312/';
// The fixture view is opt-in, so the observe suite's pages do not change (fixture-views.ts).
const URL = `${BASE}${BASE.includes('?') ? '&' : '?'}fixture-views=1`;
// Made up for the test, as in server typed-secret.test.ts.
const TYPED = 'fictional-bench-password';
const NAME = 'Ada Field';
const FLOW = 'field-verdicts-typed';
const ACT_TIMEOUT_MS = 6000;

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
    return {
      verified: 'refused',
      refused: true,
      detail: String(error?.message ?? error).slice(0, 240),
    };
  }
  const body = parse(r.text);
  return {
    verified: String(body.verified ?? (r.isError ? 'refused' : 'unknown')),
    refused: true === r.isError || body.verified === undefined,
    detail: String(body.because ?? body.error ?? r.text ?? '').slice(0, 240),
  };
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
  accuracy: 0 === cases.length ? 0 : correct / cases.length,
};
writeFileSync(RESULT, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
if (correct !== cases.length) {
  process.exitCode = 1;
}
