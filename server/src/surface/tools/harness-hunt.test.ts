import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DisparityKind, Verified, type JournalAction } from '@reticlehq/core';
import type { ToolDeps } from './tool-kit.js';
import { fakeApp } from '@/features/harness/explore/fake-app.js';
import type { ToolOutcome } from '@/features/harness/harness.js';
import { bestOfLanes, huntAndGrade, mapFileFor } from './harness-hunt.js';

/** The agent's own tab: it asserted the goal and it held. */
const agentProved = (claim: string): JournalAction => ({
  v: 1,
  actionId: 'c1',
  tool: 'reticle_assert',
  args: {},
  effect: { claim, verified: Verified.YES },
  tRange: { from: 0, to: 1 },
  at: 1,
});

const deps = (actions: JournalAction[]): ToolDeps =>
  ({
    now: () => 1,
    sessions: {
      resolve: () => ({ id: 'harness-tab', projectId: 'web' }),
      all: () => [
        { id: 'agent-tab', projectId: 'web', readJournalActions: () => Promise.resolve(actions) },
        { id: 'other-app', projectId: 'api', readJournalActions: () => Promise.resolve(actions) },
      ],
    },
  }) as unknown as ToolDeps;

const NAV = '- navigation "Main" (ref=e1)\n  - link "Issues" (ref=e2)';

describe('grading a Harness drive after the hunt', () => {
  /*
   * Persona 7, end to end: the agent proved "Reopened by" on the issue; the Harness searched words no
   * title has. The goal is undecided with where it looked, and the run carries a discoverability
   * finding rather than a failed check on the app.
   */
  it('reports a goal the agent proved and the Harness could not find', async () => {
    const app = fakeApp(
      {
        '/issues?q=checkout+defect': { tree: `${NAV}\n- heading "Nothing matches that filter"` },
        '/issues': { tree: `${NAV}\n- link "Check failed: pay" (ref=e30)` },
      },
      '/issues?q=checkout+defect',
    );
    const graded = await huntAndGrade(
      deps([agentProved("text containing 'Reopened by'")]),
      app.invoke,
      {
        goals: ['Reopened by'],
        opening: '- heading "Impact"',
        journey: 'Ana opens the issue Tom also hit and reads who reopened it',
      },
    );
    expect(graded.goals[0]).toMatchObject({ text: 'Reopened by', verified: Verified.UNKNOWN });
    expect(graded.goals[0]?.reason).toContain(
      'not found after searching /issues?q=checkout+defect → /issues',
    );
    expect(graded.disparity).toEqual([
      expect.objectContaining({ kind: DisparityKind.DISCOVERABILITY, goal: 'Reopened by' }),
    ]);
    expect(app.calls.some(([name]) => 'reticle_assert' === name)).toBe(false);
  });

  /* Persona 22: the hunt's own navigations are the Harness driving the app, and are kept to say so. */
  it('keeps the navigations and clicks the hunt made, and nothing that checks', async () => {
    const app = fakeApp(
      {
        '/issues?q=checkout+defect': { tree: `${NAV}\n- heading "Nothing matches that filter"` },
        '/issues': { tree: `${NAV}\n- link "Check failed: pay" (ref=e30)` },
      },
      '/issues?q=checkout+defect',
    );
    const graded = await huntAndGrade(deps([]), app.invoke, {
      goals: ['Reopened by'],
      opening: '- heading "Impact"',
      journey: 'Ana opens the issue Tom also hit and reads who reopened it',
    });
    expect(graded.moved.length).toBeGreaterThan(0);
    expect(
      graded.moved.every((c) => 'reticle_navigate' === c.name || 'reticle_act' === c.name),
    ).toBe(true);
  });

  /* Persona 1, end to end: found where the map says, graded `yes` there, and findable both ways. */
  it('grades where the hunt found the goal', async () => {
    const app = fakeApp(
      {
        '/runs': { tree: `${NAV}\n- heading "Runs"` },
        '/overview': { tree: `${NAV}\n- heading "Impact"`, below: ['Things it did in your app'] },
      },
      '/runs',
    );
    const graded = await huntAndGrade(
      deps([agentProved("text containing 'Things it did in your app'")]),
      app.invoke,
      {
        goals: ['Things it did in your app'],
        opening: '- heading "Home"',
        journey: 'Dana keeps Mine and scrolls down',
        map: {
          surveyedAt: 0,
          pages: [
            { route: '/overview', texts: ['Things it did in your app'], controls: [], at: 0 },
          ],
        },
      },
    );
    expect(graded.goals).toEqual([{ text: 'Things it did in your app', verified: Verified.YES }]);
    expect(graded.disparity[0]?.kind).toBe(DisparityKind.FINDABLE);
  });

  it('grades an answer goal from a matching held check without hunting the question text (#2862)', async () => {
    const app = fakeApp({ '/': { tree: '- link "Show HN: Proof layer" (ref=e1)' } }, '/');
    const heldCheck: ToolOutcome = {
      id: 'a1',
      name: 'reticle_assert',
      args: { predicate: { kind: 'text', contains: 'Show HN: Proof layer' } },
      result: { verified: Verified.YES },
      isError: false,
    };
    const matched = await huntAndGrade(deps([]), app.invoke, {
      goals: [{ text: 'the title of the top story', kind: 'answer' }],
      journey: 'Go to https://news.ycombinator.com and tell me the title of the top story',
      toolCalls: [heldCheck],
      answer: 'Show HN: Proof layer',
    });
    expect(matched.goals[0]).toMatchObject({
      kind: 'answer',
      text: 'Show HN: Proof layer',
      verified: Verified.YES,
    });
    expect(matched.answer).toEqual({
      text: 'Show HN: Proof layer',
      proof: {
        tool: 'reticle_assert',
        kind: 'text',
        contains: 'Show HN: Proof layer',
        verified: Verified.YES,
      },
    });
    expect(app.calls.some(([name]) => 'reticle_scroll_to' === name)).toBe(false);

    const mismatched = await huntAndGrade(deps([]), app.invoke, {
      goals: [{ text: 'the title of the top story', kind: 'answer' }],
      journey: 'Go to https://news.ycombinator.com and tell me the title of the top story',
      toolCalls: [heldCheck],
      answer: 'Different story',
    });
    expect(mismatched.answer).toBeUndefined();
    expect(mismatched.goals[0]).toMatchObject({
      kind: 'answer',
      verified: Verified.UNKNOWN,
    });
    expect(mismatched.goals[0]?.reason).toContain('Reticle could not show the answer on the page');
    expect(mismatched.goals[0]?.reason).toContain('Different story');
  });
});

/*
 * From a persona drive: the third lane proved the end text, and the run read NOT PROVED because the goal
 * was graded on the caller's tab, still on /login. A goal is graded where a lane reached it.
 */
describe('a plan run in several lanes', () => {
  it('takes, per goal, the lane that proved it', () => {
    const lane = (verified: Verified) => ({
      goals: [{ text: 'acme-checkout', verified }],
      disparity: [],
      moved: [],
    });
    expect(
      bestOfLanes([lane(Verified.UNKNOWN), lane(Verified.NO), lane(Verified.YES)]).goals,
    ).toEqual([{ text: 'acme-checkout', verified: Verified.YES }]);
    expect(bestOfLanes([lane(Verified.UNKNOWN), lane(Verified.NO)]).goals[0]?.verified).toBe(
      Verified.NO,
    );
  });
});

/*
 * Persona 21, live: Memory was two clicks from where the drive stopped, the agent had proved both
 * goals on a tab that had since closed, and the hunt gave up on the page it started on.
 */
describe('the live persona 21 miss', () => {
  const NAV21 = '- complementary\n  - navigation "Main" (ref=e97)\n    - link "Flows" (ref=e102)';
  const journalOf = (claim: string): string =>
    `${JSON.stringify({
      v: 1,
      actionId: 'c1',
      tool: 'reticle_assert',
      args: {},
      effect: { claim, verified: Verified.YES },
      tRange: { from: 0, to: 1 },
      at: 1,
    })}\n`;

  it('reaches Memory through Flows, grades the goal it can find there, and compares with a closed tab', async () => {
    const app = fakeApp(
      {
        '/overview': { tree: `${NAV21}\n- heading "Impact"`, press: { e102: { to: '/flows' } } },
        '/flows': {
          tree: '- main\n  - navigation "Flows" (ref=e144)\n    - link "Memory" (ref=e150)',
          press: { e150: { to: '/memory' } },
        },
        '/memory': { tree: '- heading "Memory"\n- button "Free shipping threshold" (ref=e162)' },
      },
      '/overview',
    );
    // Keyed the way the hunt builds them (`path.join`), so Windows' separators match too.
    const sessionsDir = join('/p/.reticle', 'sessions');
    const files: Record<string, string> = {
      [join(sessionsDir, 'lease-closed', 'actions.jsonl')]: journalOf(
        "text containing 'Free shipping threshold'",
      ),
    };
    const deps = {
      now: () => 1,
      reticleRoot: '/p/.reticle',
      fs: {
        readdir: (dir: string) => Promise.resolve(sessionsDir === dir ? ['lease-closed'] : []),
        readFile: (path: string) =>
          files[path] === undefined
            ? Promise.reject(new Error('ENOENT'))
            : Promise.resolve(files[path]),
        exists: (path: string) => Promise.resolve(files[path] !== undefined),
      },
      sessions: {
        resolve: () => ({ id: 'harness-tab', projectId: 'web', artifactRoot: '/p/.reticle' }),
        all: () => [],
      },
    } as unknown as ToolDeps;
    const graded = await huntAndGrade(deps, app.invoke, {
      goals: ['Free shipping threshold', 'chose to keep these words'],
      opening: '- heading "Impact"',
      journey: 'Bea opens Memory and keeps the words the team agreed on',
      map: {
        surveyedAt: 0,
        pages: [{ route: '/flows', texts: [], controls: ['link "Memory"'], at: 0 }],
      },
    });
    expect(app.route()).toBe('/memory');
    expect(graded.goals[0]).toEqual({ text: 'Free shipping threshold', verified: Verified.YES });
    expect(graded.goals[1]?.reason).toContain('/flows: link "Memory"');
    expect(graded.disparity).toEqual([
      expect.objectContaining({ goal: 'Free shipping threshold', kind: DisparityKind.FINDABLE }),
    ]);
  });
});

/*
 * Seen from Reticle Desktop: every task ran in one project, and its one Harness map held routes from
 * four sites. The hunt for a saucedemo goal opened Wikipedia's /w/index.php on saucedemo's host. A
 * map holds the routes of one origin only.
 */
describe('the Harness map of a site', () => {
  it('is one file per origin, and one for all the paths of an origin', () => {
    const wiki = mapFileFor('https://en.wikipedia.org/wiki/Main_Page');
    expect(mapFileFor('https://en.wikipedia.org/w/index.php?search=x')).toBe(wiki);
    expect(mapFileFor('https://www.saucedemo.com/')).not.toBe(wiki);
    expect(mapFileFor('http://localhost:5173/')).not.toBe(mapFileFor('http://localhost:3000/'));
    expect(wiki).toMatch(/^harness-map-[0-9a-f]{8}\.json$/);
  });

  it('keeps the old single file when the page has no origin', () => {
    expect(mapFileFor(undefined)).toBe('harness-map.json');
    expect(mapFileFor('not a url')).toBe('harness-map.json');
    expect(mapFileFor('about:blank')).toBe('harness-map.json');
  });
});

/*
 * Seen on a long login task: the drive checked "You logged into a secure area!" on the page that
 * showed it, and the check held. Then it logged out, as asked. Grading looked for the first goal only
 * where the drive ended, where it can no longer be, and the run was not proved.
 */
describe('a goal checked on the way', () => {
  const LOGIN = '- heading "Login Page"\n- text "You logged out of the secure area!"';
  const IN = 'You logged into a secure area!';
  const OUT = 'You logged out of the secure area!';

  it('counts when a check of it held during the drive', async () => {
    const app = fakeApp({ '/login': { tree: LOGIN } }, '/login');
    const graded = await huntAndGrade(deps([]), app.invoke, {
      goals: [IN, OUT],
      opening: '- heading "Login Page"',
      proved: [IN],
    });
    expect(graded.goals[0]).toMatchObject({ text: IN, verified: Verified.YES });
    expect(graded.goals[0]?.reason).toContain('during the drive');
    expect(graded.goals[1]).toMatchObject({ text: OUT, verified: Verified.YES });
  });

  it('never makes the end goal, or a goal the page showed before the drive, a pass', async () => {
    const app = fakeApp({ '/login': { tree: '- heading "Login Page"' } }, '/login');
    const graded = await huntAndGrade(deps([]), app.invoke, {
      goals: [IN, OUT],
      opening: `- heading "Login Page"\n- text "${IN}"`,
      proved: [IN, OUT],
    });
    expect(graded.goals.map((g) => g.verified)).not.toContain(Verified.YES);
  });
});

/*
 * Seen on a held-out task: "check that the field holds "42"". The hunt searched pages for the word
 * "42", which is in no text, and its reload cleared the field before the value was checked.
 */
describe('a value the persona says a field holds', () => {
  it('is not hunted by its word, so the field keeps it', async () => {
    const app = fakeApp(
      { '/inputs': { tree: '- spinbutton (ref=e8) [value="41"]' }, '/': { tree: NAV } },
      '/inputs',
    );
    const graded = await huntAndGrade(deps([]), app.invoke, {
      goals: [{ text: '42', field: true }],
      opening: '- spinbutton (ref=e8)',
      reached: ['/inputs'],
      journey: 'Type 42 into the number field and check that the field holds "42"',
    });
    expect(graded.moved).toEqual([]);
    expect(graded.goals[0]?.reason ?? '').not.toContain('not found after searching');
  });
});
