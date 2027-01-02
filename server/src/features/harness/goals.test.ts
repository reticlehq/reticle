import { describe, expect, it } from 'vitest';
import { asRecord, ReticleTool } from '@reticlehq/core';
import {
  asksOnlyToCheck,
  blockedBy,
  checkExpect,
  checkCounts,
  checkGoals,
  countGoalsIn,
  endOf,
  endGoalsOf,
  goalOfDrive,
  goalsIn,
  goalsMet,
  lookFor,
  parseGoals,
  unprovedGoals,
  withoutOptions,
  writtenByHarness,
} from './goals.js';

describe('the goals a drive was asked to prove (#1316)', () => {
  it('are the strings the persona quoted', () => {
    expect(
      goalsIn('check that "Ada Lovelace" and “Grace Hopper” are listed, don\'t delete'),
    ).toEqual(['Ada Lovelace', 'Grace Hopper']);
    expect(goalsIn('click around')).toEqual([]);
    expect(goalsIn(undefined)).toEqual([]);
  });

  // A persona quoting an issue title with quotes in it got three goals: `{`, `:` and `}`.
  it('keeps a quoted goal whole when it has quotes inside it', () => {
    expect(
      goalsIn('open the issue "Check failed: an element matching {"testid":"pay"}" and read it'),
    ).toEqual(['Check failed: an element matching {"testid":"pay"}']);
  });

  // "must not show "payments"" was graded as a goal to show payments, so isolation was unprovable.
  it('reads a negated quote as text that must be absent', () => {
    expect(
      parseGoals(
        'the list must name marketing and must not show "payments", ending when the page shows "Passed"',
      ),
    ).toEqual([{ text: 'payments', absent: true }, { text: 'Passed' }]);
    expect(parseGoals('it doesn\'t show "Draft" until you click "Publish"')).toEqual([
      { text: 'Draft', absent: true },
      { text: 'Publish' },
    ]);
    expect(goalsIn('must not show "payments", ending on "Passed"')).toEqual(['Passed']);
    expect(
      parseGoals(
        'place the order without the coupon, ending when the page shows "Order confirmed"',
      ),
    ).toEqual([{ text: 'Order confirmed' }]);
  });

  // Seen from Reticle Desktop on a long task: the quoted button was graded as a goal. It was on the
  // page before the drive started, so it read "already true", and the run was not proved.
  it('reads a quoted control the persona says to click as a control, when another quote is the end', () => {
    expect(
      goalsIn(
        'Open the alerts page, click "Click for JS Confirm", accept it, and check the page says "You clicked: Ok"',
      ),
    ).toEqual(['You clicked: Ok']);
    expect(goalsIn('press the "Save" button, then see "Saved"')).toEqual(['Saved']);
    // With no other end named, the control stays: it is all the persona gave.
    expect(goalsIn('click "Publish"')).toEqual(['Publish']);
  });

  // Seen on a long task: "check that exactly two "Delete" buttons are left" passed because the word
  // "Delete" was on the page. A count of controls is not a text the page shows: no goal of that
  // shape is graded by the word, so the run cannot pass on it.
  it('reads a counted control as a count, not as a text to find', () => {
    expect(
      goalsIn(
        'Click "Add Element" three times, then delete one of the added elements, and check that exactly two "Delete" buttons are left',
      ),
    ).toEqual([]);
    expect(goalsIn('check that 3 "Remove" links show')).toEqual([]);
    // A quoted message is still a goal, and so is a control named without a count.
    expect(goalsIn('check that the page says "2 items left"')).toEqual(['2 items left']);
  });

  // Seen on a long task: "choose "Option 2" in the dropdown". "Option 2" was one of the options
  // on the page as it opened, so the goal read as already shown and nothing could prove it.
  it('does not take an option of a dropdown as text the page showed before the drive', () => {
    const opening =
      '- combobox (ref=e8)\n  - option "Option 1" (ref=e10)\n  - option "Option 2" (ref=e11)';
    expect(withoutOptions(opening)).not.toContain('Option 2');
    expect(withoutOptions(opening)).toContain('combobox');
  });

  // Seen from Reticle Desktop: a person typed "check that the page says You clicked: Ok" with no
  // quotes. The drive had no goal, so nothing could prove the task, and every run was "not proved".
  it('reads the text after "says" or "shows" in a check that quotes nothing', () => {
    expect(
      goalsIn(
        'Open https://the-internet.herokuapp.com/javascript_alerts, click Click for JS Confirm, accept it, and check that the page says You clicked: Ok',
      ),
    ).toEqual(['You clicked: Ok']);
    expect(
      goalsIn(
        'finish the order, and check that the page says Thank you for your order! Then stop.',
      ),
    ).toEqual(['Thank you for your order']);
    expect(goalsIn('Verify the list shows Ada Lovelace; then sign out')).toEqual(['Ada Lovelace']);
    expect(parseGoals('make sure the page does not show Error 500.')).toEqual([
      { text: 'Error 500', absent: true },
    ]);
    // A quote decides alone: the words around it are not a second goal.
    expect(goalsIn('check that the page says "Saved" after the click')).toEqual(['Saved']);
    expect(goalsIn('click the button that says Next')).toEqual([]);
  });

  it('reads a question task as an answer goal without polluting literal text goals (#2862)', () => {
    expect(
      parseGoals('Go to https://news.ycombinator.com and tell me the title of the top story'),
    ).toEqual([{ text: 'the title of the top story', kind: 'answer' }]);
    expect(parseGoals('What is the current plan name?')).toEqual([
      { text: 'the current plan name', kind: 'answer' },
    ]);
    expect(parseGoals("What's the cart total?")).toEqual([
      { text: 'the cart total', kind: 'answer' },
    ]);
    expect(parseGoals('Find out who reopened the issue')).toEqual([
      { text: 'who reopened the issue', kind: 'answer' },
    ]);
    expect(parseGoals('How many items are in stock?')).toEqual([
      { text: 'How many items are in stock', kind: 'answer' },
    ]);
    expect(
      goalsIn('Go to https://news.ycombinator.com and tell me the title of the top story'),
    ).toEqual([]);
    expect(
      endOf('Go to https://news.ycombinator.com and tell me the title of the top story'),
    ).toBeUndefined();
    expect(parseGoals('Check that the page says "What is new"')).toEqual([{ text: 'What is new' }]);
    expect(parseGoals('Click "Submit", then tell me the error message')).toEqual([
      { text: 'the error message', kind: 'answer' },
    ]);
  });

  /** A page whose snapshot reads `tree`; `below` holds text only a scroll brings into the tree. */
  const page = (tree: string, assertSays: string, below: readonly string[] = []) => {
    const asked: [string, Record<string, unknown>][] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      asked.push([name, args]);
      if (ReticleTool.SNAPSHOT === name) {
        return Promise.resolve({ tree });
      }
      if (ReticleTool.SCROLL_TO === name) {
        const value = String(args['value']);
        return Promise.resolve({ found: tree.includes(value) || below.includes(value) });
      }
      if (ReticleTool.WAIT_FOR === name) {
        return Promise.resolve({ pass: true });
      }
      return Promise.resolve({ verified: assertSays });
    };
    return { asked, invoke };
  };
  const asserts = (asked: [string, Record<string, unknown>][]) =>
    asked.filter(([name]) => ReticleTool.ASSERT === name).map(([, args]) => args['predicate']);

  it('records one assert over the quotes the page shows, and leaves the rest undecided', async () => {
    const p = page('heading "Ada Lovelace"', 'yes');
    const checks = await checkGoals(p.invoke, ['Ada Lovelace', 'Grace Hopper']);
    expect(asserts(p.asked)).toEqual([{ kind: 'text', contains: 'Ada Lovelace' }]);
    expect(checks.map((c) => [c.text, c.verified])).toEqual([
      ['Ada Lovelace', 'yes'],
      ['Grace Hopper', 'unknown'],
    ]);
    expect(unprovedGoals(checks)).toContain('"Grace Hopper" (inconclusive: not on the page');
  });

  /*
   * A drive that clicked through to /runs was graded `no` on an /overview text, and one that never
   * opened the issue was graded `no` on the issue's "Reopened by": both blamed the app for where
   * the Harness stopped. A goal the end page does not show, even scrolled, is undecided.
   */
  it('records no failed check when the page the drive ended on shows none of them', async () => {
    const p = page('heading "Dashboard"', 'no');
    const checks = await checkGoals(p.invoke, ['Ada Lovelace', 'Grace Hopper']);
    expect(asserts(p.asked)).toEqual([]);
    expect(checks.map((c) => c.verified)).toEqual(['unknown', 'unknown']);
  });

  // "Reopened by" sat at y≈811 and came back `unknown` on a drive that never scrolled.
  it('lets the page settle, then scrolls each goal into view by its text before judging', async () => {
    const p = page('heading "Issue"', 'yes', ['Reopened by Tom']);
    const checks = await checkGoals(p.invoke, ['Reopened by Tom']);
    expect(p.asked.map(([name]) => name)).toEqual([
      ReticleTool.WAIT_FOR,
      ReticleTool.SNAPSHOT,
      ReticleTool.SCROLL_TO,
      ReticleTool.ASSERT,
    ]);
    expect(p.asked[2]?.[1]).toMatchObject({ by: 'text', value: 'Reopened by Tom' });
    expect(checks).toEqual([{ text: 'Reopened by Tom', verified: 'yes' }]);
  });

  /*
   * From a re-drive: the Harness typed "Nina release 2", pressed Generate, and the page showed the end
   * text; one allOf over all three goals came back "no" (a typed value is a field's value, which a
   * text check does not read), and every goal was graded "no" beside a page that showed them.
   */
  it('grades each goal on its own when the joint check fails, and a shown one is never "no"', async () => {
    const tree = 'textbox "Name": Nina release 2\nheading "Generated script for: Fixed it"';
    const asked: Record<string, unknown>[] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      if (ReticleTool.SNAPSHOT === name) {
        return Promise.resolve({ tree });
      }
      if (ReticleTool.SCROLL_TO === name) {
        return Promise.resolve({ found: tree.includes(String(args['value'])) });
      }
      if (ReticleTool.ASSERT !== name) {
        return Promise.resolve({ pass: true });
      }
      asked.push(asRecord(args['predicate']));
      const contains = asRecord(args['predicate'])['contains'];
      return Promise.resolve({
        verified: 'Generated script for: Fixed it' === contains ? 'yes' : 'no',
      });
    };
    const checks = await checkGoals(invoke, ['Nina release 2', 'Generated script for: Fixed it']);
    expect(checks.map((c) => [c.text, c.verified])).toEqual([
      ['Nina release 2', 'unknown'],
      ['Generated script for: Fixed it', 'yes'],
    ]);
    expect(checks[0]?.reason).toMatch(/shown on the page/);
  });

  it('asserts an absence goal as text that is not there', async () => {
    const p = page('heading "Runs" cell "Passed"', 'yes');
    const checks = await checkGoals(p.invoke, [{ text: 'payments', absent: true }, 'Passed']);
    expect(asserts(p.asked)).toEqual([
      {
        kind: 'allOf',
        predicates: [
          { kind: 'text', contains: 'Passed' },
          { kind: 'not', predicate: { kind: 'text', contains: 'payments' } },
        ],
      },
    ]);
    expect(checks).toEqual([
      { text: 'payments', absent: true, verified: 'yes' },
      { text: 'Passed', verified: 'yes' },
    ]);
  });

  it('leaves an absence undecided when the drive never reached the page it ends on', async () => {
    const p = page('heading "Home"', 'yes');
    const checks = await checkGoals(p.invoke, [{ text: 'payments', absent: true }, 'Passed']);
    expect(asserts(p.asked)).toEqual([]);
    expect(checks.map((c) => c.verified)).toEqual(['unknown', 'unknown']);
  });

  it('never records a "no" for the start state a working app replaced', async () => {
    // "goes from "Count is 0" to "Count is 1"": one assert, on the end state, and it held.
    const p = page('button "Count is 1"', 'yes');
    await checkGoals(p.invoke, ['Count is 0', 'Count is 1']);
    expect(asserts(p.asked)).toEqual([{ kind: 'text', contains: 'Count is 1' }]);
  });

  /*
   * A Harness drive asked to "check the page shows "Compose"" synced as Passed: "Compose" was a
   * sidebar label on the page before the drive did anything, so asserting it at the end held and
   * proved nothing. A goal the opening page already showed is not checked and is not proved.
   */
  it('never checks a goal the page showed before the drive started, and never calls it proved', async () => {
    const p = page('button "Compose"', 'yes');
    const checks = await checkGoals(p.invoke, ['Compose'], 'link "Compose" heading "Deployments"');
    expect(asserts(p.asked)).toEqual([]);
    expect(checks).toEqual([
      {
        text: 'Compose',
        verified: 'unknown',
        reason:
          'already_true: it was on the page before the drive started, so seeing it proves nothing',
      },
    ]);
    expect(unprovedGoals(checks)).toContain(
      '"Compose" (already_true: it was on the page before the drive started',
    );
  });

  it('still checks the goals the opening page did not show', async () => {
    const p = page('heading "Saved" button "Compose"', 'yes');
    const checks = await checkGoals(p.invoke, ['Compose', 'Saved'], 'link "Compose"');
    expect(asserts(p.asked)).toEqual([{ kind: 'text', contains: 'Saved' }]);
    expect(checks.map((c) => [c.text, c.verified])).toEqual([
      ['Compose', 'unknown'],
      ['Saved', 'yes'],
    ]);
  });

  it('counts a check that could not run as not proved', async () => {
    const checks = await checkGoals(() => Promise.reject(new Error('tab gone')), ['Ada']);
    expect(checks.map((c) => [c.text, c.verified])).toEqual([['Ada', 'unknown']]);
    expect(unprovedGoals([{ text: 'Ada', verified: 'yes' }])).toBeUndefined();
  });
});

/*
 * A Harness drive asked to rename a plan made two clicks, reached the /plans list and was graded
 * PROVED on all three quoted goals: the plan it had just saved was named after the journey, and
 * that name, listed on /plans, held every quote. Text the Harness wrote proves nothing about the app.
 */
describe('a goal shown only in text the Harness wrote itself', () => {
  const journey =
    'Go to Flows, open the Plans tab, open Checkout regression, change its name to Checkout ' +
    'regression v2, and save. End when the page shows "Saved. The next run tests the plan as it is now."';
  const goals = [
    'Checkout regression',
    'Checkout regression v2',
    'Saved. The next run tests the plan as it is now.',
  ];
  /** The /plans list as the snapshot reads it: the saved plan's name, cut at 80 characters. */
  const row = `${journey.slice(0, 80)}…`;
  const app = (tree: string, found: string) => {
    const asked: [string, Record<string, unknown>][] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      asked.push([name, args]);
      if (ReticleTool.SNAPSHOT === name) {
        return Promise.resolve({ tree });
      }
      // The browser's text search lands on the row too, and hands back its cut text.
      if (ReticleTool.SCROLL_TO === name) {
        return Promise.resolve({ found: true, element: { text: found } });
      }
      if (ReticleTool.WAIT_FOR === name) {
        return Promise.resolve({ pass: true });
      }
      return Promise.resolve({ verified: 'yes' });
    };
    return { asked, invoke };
  };

  it('is never proved by the name of the plan the Harness saved', async () => {
    const p = app(`- heading "Harness plans"\n- link "${row}" (ref=e1)`, row);
    const checks = await checkGoals(p.invoke, goals, undefined, [journey]);
    expect(p.asked.filter(([name]) => ReticleTool.ASSERT === name)).toEqual([]);
    expect(checks.map((c) => c.verified)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(await lookFor(p.invoke, goals[2] ?? '', [journey])).toBe(false);
  });

  it('is still proved where the app shows it itself', async () => {
    const status = 'Saved. The next run tests the plan as it is now.';
    const p = app(`- link "${row}" (ref=e1)\n- status "${status}"`, status);
    const checks = await checkGoals(p.invoke, [status], undefined, [journey]);
    expect(checks).toEqual([{ text: status, verified: 'yes' }]);
  });

  it('tells a name the Harness wrote from an app text that only contains a goal', () => {
    expect(writtenByHarness(row, 'Checkout regression', [journey])).toBe(true);
    expect(writtenByHarness(`${journey} and 5 more`, 'Checkout regression', [journey])).toBe(true);
    expect(writtenByHarness('Checkout regression', 'Checkout regression', [journey])).toBe(false);
    expect(writtenByHarness('Checkout regression v2', 'Checkout regression', [journey])).toBe(
      false,
    );
    expect(writtenByHarness(row, 'Checkout regression', [])).toBe(false);
  });
});

describe('an outcome the journey must end in', () => {
  const route = { kind: 'route', path: '/orders/confirmed' };

  it('is asserted as given and graded by the engine', async () => {
    const asked: [string, Record<string, unknown>][] = [];
    const check = await checkExpect((name, args) => {
      asked.push([name, args]);
      return Promise.resolve({ verified: 'no' });
    }, route);
    expect(asked).toEqual([[ReticleTool.ASSERT, { predicate: route }]]);
    expect(check.verified).toBe('no');
    expect(check.text).toContain('/orders/confirmed');
    expect(unprovedGoals([check])).toContain('/orders/confirmed');
  });

  it('is unknown, never a pass, when the assert cannot run', async () => {
    const check = await checkExpect(() => Promise.reject(new Error('gone')), route);
    expect(check.verified).toBe('unknown');
  });
});

/*
 * A drive whose one click held synced as Passed while the goal it was given ("check the page shows
 * "Compose"") was not proved. The goals decide whether the journey was done; a held click does not.
 */
describe('whether the drive met the goals it was given', () => {
  it('says nothing when it was given none', () => {
    expect(goalsMet([])).toBeUndefined();
  });
  it('is met only when every goal was proved', () => {
    expect(goalsMet([{ text: 'Saved', verified: 'yes' }])).toBe(true);
    expect(
      goalsMet([
        { text: 'Saved', verified: 'yes' },
        { text: 'Compose', verified: 'unknown' },
      ]),
    ).toBe(false);
    expect(goalsMet([{ text: 'Saved', verified: 'no' }])).toBe(false);
  });
});

/*
 * A run answered `goalMet: true` with zero actions on a tab that already showed the end state, and
 * another with both of its goals `unknown`: the driver's word was reported as the result.
 */
describe('the goal verdict a drive reports', () => {
  const yes = { text: 'Saved', verified: 'yes' };
  const already = { text: 'Passed', verified: 'unknown', reason: 'already_true: …' };

  it('is never met without an action that ran, whatever the driver said', () => {
    expect(goalOfDrive(true, [], false)).toBe(false);
  });

  it('is decided by the goals, not the driver, when there are goals', () => {
    expect(goalOfDrive(true, [already], true)).toBe(false);
    expect(goalOfDrive(undefined, [yes], true)).toBe(true);
  });

  /*
   * Persona 22: the plan rewrote the end text, so the driver's own end check failed and it said it
   * missed; the Harness then found the persona's own words and proved them `yes`. A goal the run
   * proved is met, whatever the driver said and whether the drive or the hunt reached it.
   */
  it('is met when the run proved every goal, whatever the driver said', () => {
    expect(goalOfDrive(false, [yes], true)).toBe(true);
    expect(goalOfDrive(true, [yes], false)).toBe(true);
  });

  it("keeps the driver's word with no goals, and says nothing when nothing judged it", () => {
    expect(goalOfDrive(true, [], true)).toBe(true);
    expect(goalOfDrive(undefined, [], true)).toBeUndefined();
    expect(goalOfDrive(undefined, [], false)).toBeUndefined();
  });
});

/*
 * A re-drive graded "Nina release 2" and "Fixed the login timeout" (values the drive TYPED) as goals,
 * "no", beside an end text the page showed. A value the drive typed is an input; only the journey's
 * end (its last quote) is graded even when it was typed, because saving "Order 7" and then seeing
 * "Order 7" in the list is exactly the journey.
 */
describe('the goals a drive is graded on', () => {
  it('leaves out a quoted value the drive typed, but never the end', () => {
    expect(
      endGoalsOf(
        [
          { text: 'Nina release 2' },
          { text: 'Fixed the login timeout' },
          { text: 'Generated script' },
        ],
        ['Nina release 2', 'Fixed the login timeout'],
      ),
    ).toEqual([{ text: 'Generated script' }]);
    expect(endGoalsOf([{ text: 'Order 7' }], ['Order 7'])).toEqual([{ text: 'Order 7' }]);
    expect(
      endGoalsOf([{ text: 'payments', absent: true }, { text: 'Passed' }], ['payments']),
    ).toEqual([{ text: 'payments', absent: true }, { text: 'Passed' }]);
  });

  /*
   * Seen on a long TodoMVC task: "call mom" was typed but never sent, so it was never added, and
   * the run passed on "2 items left" alone. What a task says to add is its outcome, typed or not.
   */
  it('keeps a value the task says to add: the item must show, not only be typed', () => {
    const goals = parseGoals(
      'Add the todos "buy milk", "pay bills" and "call mom". Check the page says "2 items left"',
    );
    expect(endGoalsOf(goals, ['buy milk', 'pay bills', 'call mom']).map((g) => g.text)).toEqual([
      'buy milk',
      'pay bills',
      'call mom',
      '2 items left',
    ]);
    const search = parseGoals('Search for "milk" and check the page says "3 results"');
    expect(endGoalsOf(search, ['milk']).map((g) => g.text)).toEqual(['3 results']);
  });
});

// Driven over MCP: the drive ended on "Generating…" with the POST that writes the end still open.
// A settle whose window starts at this call cannot see a request opened before it, so the page
// read as settled and the end was looked for a second too early.
describe('looking for an end settles over the whole session', () => {
  it('waits from the session start, so a request opened before the look still counts', async () => {
    const waits: Record<string, unknown>[] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      if (ReticleTool.WAIT_FOR === name) {
        waits.push(args);
      }
      return Promise.resolve({ tree: '- text "Done"', found: true });
    };
    await lookFor(invoke, 'Done');
    expect(waits[0]?.['since']).toBe(0);
  });
});

// Seen in Reticle Desktop: "check that Wikipedia's Paris page says Seine" ended "Not found on the
// pages it reached" after 45 actions. Wikipedia had served the engine's browser a bot check, so the
// article was never on screen, and the reason said nothing about it.
describe('blockedBy: a page that refuses an automated browser', () => {
  it('names the refusal for a bot check, a CAPTCHA or a browser check', () => {
    for (const page of [
      '- paragraph [text="We suspect this request is automated: if so, please respect our robot policy."]',
      '- heading "Verify you are human by completing the action below."',
      '- text "Our systems have detected unusual traffic from your computer network."',
      '- heading "Just a moment..."',
    ]) {
      expect(blockedBy(page), page).toMatch(/refused Reticle's automated browser/);
    }
  });

  it('is silent for an ordinary page, also one that mentions robots', () => {
    expect(
      blockedBy('- heading "Paris" - text "The Seine runs through the city."'),
    ).toBeUndefined();
    expect(blockedBy('- text "Robots for warehouses"')).toBeUndefined();
    // A side agent's review: many login and sign-up pages carry a reCAPTCHA badge or checkbox and
    // still work. Reticle must test them, so a badge or a checkbox alone is not a bot wall.
    const login = [
      '- heading "Sign in"',
      '- textbox "Email"',
      '- checkbox "I\'m not a robot"',
      '- text "This site is protected by reCAPTCHA and the Google Privacy Policy applies."',
      '- button "Sign in"',
    ].join('\n');
    expect(blockedBy(login)).toBeUndefined();
    expect(blockedBy(undefined)).toBeUndefined();
  });
});

// Seen in Reticle Desktop: "Open https://example.com and check that the page says documentation
// examples" ended "Not proved: On the page when it opened. Nothing acted". The person asked only
// to check, and the page said it. The already-shown rule is for a task that acts: there, text
// that was on the page before the drive proves nothing.
describe('asksOnlyToCheck: a task that only looks', () => {
  it('is a task that opens a page and checks it', () => {
    expect(asksOnlyToCheck('Open https://example.com and check that the page says "Example"')).toBe(
      true,
    );
    expect(asksOnlyToCheck('Go to /pricing and verify it shows "Pro"')).toBe(true);
    expect(asksOnlyToCheck('Make sure the footer says "2026"')).toBe(true);
    expect(
      asksOnlyToCheck(
        'Open https://example.com and check that the page says documentation examples',
      ),
    ).toBe(true);
  });

  it('is not a task that acts on the app before it checks', () => {
    for (const task of [
      'Add the blue mug to the cart and check that the page says "Receipt"',
      'Search for Eiffel Tower and check that the article says "Paris"',
      'Sign in and check that it says "Welcome"',
      'Fill the form, submit it, and check that the page says "Thanks"',
      'Buy the mug and confirm the receipt shows',
      // A side agent's review: an action that no list names must not read as "only checks".
      'Rename the file, then check it says "Report"',
      'Archive the email and verify the inbox says "Empty"',
      'Approve the request. Check that it says "Approved"',
      'Check that it says "Cart", then click "Buy"',
    ]) {
      expect(asksOnlyToCheck(task), task).toBe(false);
    }
    expect(asksOnlyToCheck(undefined)).toBe(false);
  });
});

// Seen on a long task: "check that exactly two "Delete" buttons are left" could not be proved, as no
// check could state a number. The count is graded with an element check that counts.
describe('a count of controls the persona names', () => {
  const L9 =
    'Click "Add Element" three times, then delete one of the added elements, and check that exactly two "Delete" buttons are left';

  it('is read with its number, its role and its name', () => {
    expect(countGoalsIn(L9)).toEqual([{ name: 'Delete', role: 'button', count: 2 }]);
    expect(countGoalsIn('check that 3 "Remove" links show')).toEqual([
      { name: 'Remove', role: 'link', count: 3 },
    ]);
    // "only" with no number gives nothing to count.
    expect(countGoalsIn('check that only "Save" buttons show')).toEqual([]);
    expect(countGoalsIn('check that the page says "2 items left"')).toEqual([]);
  });

  it('is graded by an element check with the count', async () => {
    const asked: unknown[] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      asked.push({ name, args });
      return Promise.resolve({ verified: 'yes' });
    };
    const checks = await checkCounts(invoke, countGoalsIn(L9), '- button "Add Element" (ref=e1)');
    expect(checks).toEqual([{ text: '2 "Delete" button(s)', verified: 'yes' }]);
    expect(asked).toContainEqual({
      name: ReticleTool.ASSERT,
      args: {
        predicate: { kind: 'element', query: { role: 'button', name: 'Delete' }, count: 2 },
      },
    });
  });

  it('proves nothing when the page showed that count before the drive', async () => {
    const invoke = (): Promise<unknown> => Promise.resolve({ verified: 'yes' });
    const opening = '- button "Delete" (ref=e1)\n- button "Delete" (ref=e2)';
    const [check] = await checkCounts(invoke, countGoalsIn(L9), opening);
    expect(check?.verified).toBe('unknown');
  });
});

// Seen on a held-out task: "Tick the first checkbox and check that both checkboxes are checked". No
// text names the end, so nothing graded it, and only the model's word said it was done.
describe('a count of controls in a state', () => {
  const L11 = 'Tick the first checkbox and check that both checkboxes are checked';

  it('is read with its number, its role and its state', () => {
    expect(countGoalsIn(L11)).toEqual([{ role: 'checkbox', count: 2, state: 'checked' }]);
    expect(countGoalsIn('check that 3 buttons are disabled')).toEqual([
      { role: 'button', count: 3, state: 'disabled' },
    ]);
  });

  it('is graded by an element check with the count and the state', async () => {
    const asked: unknown[] = [];
    const invoke = (_name: string, args: Record<string, unknown>): Promise<unknown> => {
      asked.push(args);
      return Promise.resolve({ verified: 'yes' });
    };
    const opening = '- checkbox (ref=e1)\n- checkbox [checked] (ref=e2)';
    const checks = await checkCounts(invoke, countGoalsIn(L11), opening);
    expect(checks).toEqual([{ text: '2 checkbox(s) checked', verified: 'yes' }]);
    expect(asked).toContainEqual({
      predicate: { kind: 'element', query: { role: 'checkbox' }, count: 2, state: 'checked' },
    });
  });

  it('proves nothing when the page showed that many before the drive', async () => {
    const invoke = (): Promise<unknown> => Promise.resolve({ verified: 'yes' });
    const opening = '- checkbox [checked] (ref=e1)\n- checkbox [checked] (ref=e2)';
    const [check] = await checkCounts(invoke, countGoalsIn(L11), opening);
    expect(check?.verified).toBe('unknown');
  });
});

// Seen on held-out tasks: "check that the first row of the first table is "Bach"" was read as the
// word "Bach", which the page showed before the sort, so it proved nothing; "the first product is
// "Sauce Labs Onesie"" passed on the word alone, wherever the product stood. A position is checked
// inside the first (or last) item of the list that holds the text.
describe('a goal that names a position', () => {
  const table = (first: string, second: string): string =>
    [
      '- table',
      '  - rowgroup',
      '    - row "Last Name First Name" (ref=e9)',
      '      - columnheader "Last Name" (ref=e10)',
      '  - rowgroup',
      `    - row "${first} John" (ref=e16)`,
      `      - cell "${first}" (ref=e17)`,
      `    - row "${second} Frank" (ref=e25)`,
      `      - cell "${second}" (ref=e26)`,
    ].join('\n');
  const TASK =
    'Sort the first table by Last Name and check that the first row of the first table is "Bach"';

  // The plan stopped after two steps: "Bach" was on the page, so the end read as already shown.
  it('is not the end the plan looks for by its word', () => {
    expect(endOf(TASK)).toBeUndefined();
    expect(endOf('check that the page says "Saved"')).toBe('Saved');
  });

  it('is read with the position it names', () => {
    expect(parseGoals(TASK)).toEqual([{ text: 'Bach', position: 'first' }]);
    expect(parseGoals('check that the last item is "Zed"')).toEqual([
      { text: 'Zed', position: 'last' },
    ]);
    expect(parseGoals('check that the page says "Bach"')).toEqual([{ text: 'Bach' }]);
  });

  it('is checked inside the first item, not anywhere on the page', async () => {
    const asked: unknown[] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      if (ReticleTool.SNAPSHOT === name) {
        return Promise.resolve({ tree: table('Bach', 'Smith') });
      }
      if (ReticleTool.ASSERT === name) {
        asked.push(args);
        return Promise.resolve({ verified: 'yes' });
      }
      if (ReticleTool.SCROLL_TO === name) {
        return Promise.resolve({ found: true });
      }
      return Promise.resolve({ pass: true });
    };
    const [check] = await checkGoals(invoke, parseGoals(TASK), table('Smith', 'Bach'));
    expect(check?.verified).toBe('yes');
    expect(asked).toContainEqual({ predicate: { kind: 'text', contains: 'Bach' } });
  });

  it('is "no" when another item is first, and says which', async () => {
    const invoke = (name: string): Promise<unknown> =>
      Promise.resolve(
        ReticleTool.SNAPSHOT === name ? { tree: table('Smith', 'Bach') } : { verified: 'yes' },
      );
    const [check] = await checkGoals(invoke, parseGoals(TASK), table('Doe', 'Bach'));
    expect(check?.verified).toBe('no');
    expect(check?.reason).toContain('Smith');
  });

  // A product list read flat: each product is a run of buttons named "View details for ...".
  it('finds the first item of a flat list by the name its items share', async () => {
    const flat = (first: string, second: string): string =>
      [
        '- main',
        `  - button "View details for ${first}" (ref=e38)`,
        `    - img "${first}" (ref=e17)`,
        `  - button "View details for ${first}" (ref=e39)`,
        '  - button "Add to cart" (ref=e50)',
        `  - button "View details for ${second}" (ref=e29)`,
        `  - button "View details for ${second}" (ref=e30)`,
        '  - button "Add to cart" (ref=e52)',
      ].join('\n');
    const goal = parseGoals('sort by price and check that the first product is "Onesie"');
    const shown =
      (tree: string) =>
      (name: string): Promise<unknown> =>
        Promise.resolve(ReticleTool.SNAPSHOT === name ? { tree } : { verified: 'yes' });
    const ok = await checkGoals(shown(flat('Onesie', 'Bike')), goal, '- form "Login" (ref=e7)');
    expect(ok[0]?.verified).toBe('yes');
    const wrong = await checkGoals(shown(flat('Bike', 'Onesie')), goal, '- form "Login" (ref=e7)');
    expect(wrong[0]?.verified).toBe('no');
  });

  it('proves nothing when the item was already first before the drive', async () => {
    const invoke = (name: string): Promise<unknown> =>
      Promise.resolve(
        ReticleTool.SNAPSHOT === name ? { tree: table('Bach', 'Smith') } : { verified: 'yes' },
      );
    const [check] = await checkGoals(invoke, parseGoals(TASK), table('Bach', 'Smith'));
    expect(check?.verified).toBe('unknown');
  });

  // The drive put another row first: the goal does not hold at the end, which is a real "no".
  it('is "no" when it held before the drive but not at the end', async () => {
    const invoke = (name: string): Promise<unknown> =>
      Promise.resolve(
        ReticleTool.SNAPSHOT === name ? { tree: table('Bach', 'Smith') } : { verified: 'yes' },
      );
    const smith = parseGoals('check that the first row of the first table is "Smith"');
    const [check] = await checkGoals(invoke, smith, table('Smith', 'Bach'));
    expect(check?.verified).toBe('no');
  });

  it('is not proved when no list holds the text', async () => {
    const invoke = (name: string): Promise<unknown> =>
      Promise.resolve(
        ReticleTool.SNAPSHOT === name ? { tree: '- heading "Bach" (ref=e3)' } : { verified: 'yes' },
      );
    const [check] = await checkGoals(invoke, parseGoals(TASK), '- heading "Data" (ref=e1)');
    expect(check?.verified).toBe('unknown');
  });
});

// Seen on a held-out task: "Type 42 into the number field and check that the field holds "42"". A
// field's value is not text the page shows, so the text check could not find it and the goal stayed
// undecided. A value the persona says a field holds is checked as the field's value.
describe('a value the persona says a field holds', () => {
  const TASK = 'Type 42 into the number field and check that the field holds "42"';

  it('is read as a field value', () => {
    expect(parseGoals(TASK)).toEqual([{ text: '42', field: true }]);
    expect(parseGoals('check that the search box shows "shoes"')).toEqual([
      { text: 'shoes', field: true },
    ]);
    expect(parseGoals('check that the page says "42"')).toEqual([{ text: '42' }]);
  });

  it('is graded by the value of a field', async () => {
    const asked: unknown[] = [];
    const invoke = (name: string, args: Record<string, unknown>): Promise<unknown> => {
      if (ReticleTool.ASSERT === name) {
        asked.push(args);
        return Promise.resolve({ verified: 'yes' });
      }
      return Promise.resolve(
        ReticleTool.SNAPSHOT === name ? { tree: '- spinbutton (ref=e8) [value="42"]' } : {},
      );
    };
    const [check] = await checkGoals(invoke, parseGoals(TASK), '- spinbutton (ref=e8)');
    expect(check).toEqual({ text: '42', verified: 'yes' });
    expect(JSON.stringify(asked)).toContain('"role":"spinbutton","value":"42"');
  });

  it('proves nothing when the field held it before the drive', async () => {
    const invoke = (): Promise<unknown> => Promise.resolve({ verified: 'yes' });
    const [check] = await checkGoals(
      invoke,
      parseGoals(TASK),
      '- spinbutton (ref=e8) [value="42"]',
    );
    expect(check?.verified).toBe('unknown');
  });
});

/*
 * Seen on a held-out long task: 'Sort the first table by "Last Name" and check that the first row is
 * "Bach"'. "Last Name" was read as the end, the header was on the page from the start, and the
 * journey stopped as already there before it sorted anything.
 */
describe('a column a task sorts by', () => {
  it('is a control to click, not a text to find', () => {
    const task = 'Sort the first table by "Last Name" and check that the first row is "Bach"';
    expect(parseGoals(task).map((g) => g.text)).toEqual(['Bach']);
    expect(endOf(task)).toBeUndefined();
  });
});

/*
 * Seen on a held-out long task: "Uncheck the second checkbox, and check that no checkbox is
 * checked". No goal could be read from it, so nothing proved the end.
 */
describe('a state that no control is in', () => {
  it('is a count of zero in that state', () => {
    expect(
      countGoalsIn('Uncheck the second checkbox, and check that no checkbox is checked'),
    ).toEqual([{ role: 'checkbox', count: 0, state: 'checked' }]);
    expect(countGoalsIn('check that none of the buttons are disabled')).toEqual([
      { role: 'button', count: 0, state: 'disabled' },
    ]);
  });

  // A page read need not print a box's checked state: none shown there is not none on the page.
  it('is never already true on an opening read that shows none', async () => {
    const invoke = (): Promise<unknown> => Promise.resolve({ verified: 'yes' });
    const opening = '- checkbox (ref=e1)\n- checkbox (ref=e2)';
    const [check] = await checkCounts(
      invoke,
      countGoalsIn('check that no checkbox is checked'),
      opening,
    );
    expect(check?.verified).toBe('yes');
  });

  // The state is in a later bracket than the value: `[value="on"] [checked]`.
  it('reads a state after other brackets on the line', async () => {
    const invoke = (): Promise<unknown> => Promise.resolve({ verified: 'yes' });
    const opening =
      '- checkbox [value="on"] [checked] (ref=e1)\n- checkbox [value="on"] [checked] (ref=e2)';
    const [check] = await checkCounts(
      invoke,
      countGoalsIn('check that both checkboxes are checked'),
      opening,
    );
    expect(check?.verified).toBe('unknown');
  });
});

// A held-out long task: 'Open the author page of "Albert Einstein" and check that the page says
// "Born: March 14, 1879"'. The name was on the start page, so it read "already true" as a goal.
describe('a thing a task opens "the page of"', () => {
  it('is a thing to open, not a goal', () => {
    const task =
      'Open the author page of "Albert Einstein" and check that the page says "Born: March 14, 1879"';
    expect(parseGoals(task).map((g) => g.text)).toEqual(['Born: March 14, 1879']);
  });
});

/*
 * Seen on a held-out long task: 'Add a todo "buy bread", change it to "buy rice"'. "buy bread" was
 * kept as an item that must show, but the task itself renames it, so a done task could not pass.
 */
describe('an added item the task later changes or deletes', () => {
  it('is not an item that must show at the end', () => {
    const renamed = parseGoals(
      'Add a todo "buy bread", change it to "buy rice", and check "buy rice"',
    );
    expect(endGoalsOf(renamed, ['buy bread', 'buy rice']).map((g) => g.text)).toEqual(['buy rice']);
    const deleted = parseGoals('Add the todos "a1" and "b2", delete "a1", and check "1 item left"');
    expect(endGoalsOf(deleted, ['a1', 'b2']).map((g) => g.text)).toEqual(['b2', '1 item left']);
  });
});
