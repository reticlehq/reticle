import { describe, expect, it } from 'vitest';
import { driveFlowsFrom, driveFlowName, carriesAnAssertion, type TapeStep } from './drive-flow.js';
import type { Predicate } from '@reticlehq/core';
import { ReticleTool } from '@reticlehq/core';
import type { RecordedStep } from '@/language/flows/recording/tape/recordings.js';
import { isValidFlowName } from '@/memory/project/dir/reticle-dir.js';

const step = (expectIt: boolean, route?: string): RecordedStep => ({
  tool: ReticleTool.ACT,
  args: { ref: 'e1', action: 'click' },
  stable: true,
  ...(route === undefined ? {} : { route }),
  ...(expectIt ? { expect: { kind: 'signal', name: 'saved' } } : {}),
});

describe('a drive becomes a flow without anybody asking', () => {
  it('saves a tape that declared a consequence', () => {
    const open = { ...step(false), args: { ref: 'e0', action: 'click' } };
    const { programs, outcome } = driveFlowsFrom({ steps: [open, step(true)] });
    expect(programs[0]?.steps).toHaveLength(2);
    // The name now carries the claim, so it is derived from the same steps the tape held.
    expect(outcome.saved).toEqual([driveFlowName(undefined, [open, step(true)])]);
    expect(outcome.saved?.[0]).toContain('saved');
    expect(outcome.unprovenSteps).toBeUndefined();
  });

  /**
   * The single condition, and the reason automatic saving is safe rather than reckless.
   *
   * A tape with no `expect` replays green whatever the app does. Saving one on every session would
   * manufacture a permanent pass per drive — a false-green factory, built by the product whose whole
   * purpose is to prevent them, running unattended. So it is counted and not written.
   */
  it('keeps one step for an action tried again with its consequence declared', () => {
    // Sign-in clicked bare, then clicked again with `until`: saved as two clicks, every replay
    // signed in on the first and failed on the second, which found no form.
    expect(driveFlowsFrom({ steps: [step(false), step(true)] }).programs[0]?.steps).toEqual([
      {
        tool: ReticleTool.ACT,
        args: { ref: 'e1', action: 'click' },
        stable: true,
        expect: { kind: 'signal', name: 'saved' },
      },
    ]);
    // Declared both times: a double submit on purpose, two steps.
    expect(driveFlowsFrom({ steps: [step(true), step(true)] }).programs[0]?.steps).toHaveLength(2);
  });

  it('REFUSES to save a tape that asserts nothing, and says how much was driven', () => {
    const { programs, outcome } = driveFlowsFrom({ steps: [step(false), step(false)] });
    expect(programs, 'a flow that cannot go red is not a regression test').toEqual([]);
    expect(outcome.saved).toBeUndefined();
    expect(outcome.unprovenSteps, 'drove and proved nothing must stay visible').toBe(2);
  });

  it('does not save a journey that ran under network mocks, and counts it (#1459)', () => {
    const mocked: TapeStep = { ...step(true, '/checkout'), mocked: true };
    const { programs, outcome } = driveFlowsFrom({
      steps: [step(false, '/checkout'), mocked, step(true, '/issues')],
    });
    expect(programs.map((p) => p.startPath)).toEqual(['/issues']);
    expect(outcome.mockedSteps).toBe(2);
    expect(outcome.unprovenSteps).toBeUndefined();
    // A mocked journey that proved nothing is unproven first: the mocks are not why it was dropped.
    expect(driveFlowsFrom({ steps: [{ ...step(false), mocked: true }] }).outcome).toEqual({
      unprovenSteps: 1,
    });
  });

  it('writes nothing for a session that drove nothing', () => {
    expect(driveFlowsFrom({ steps: [] })).toEqual({ programs: [], outcome: {} });
    expect(driveFlowsFrom(undefined)).toEqual({ programs: [], outcome: {} });
  });

  it('keeps a name usable as a filename under .reticle/flows/', () => {
    expect(driveFlowName('/weird/../route with spaces')).toMatch(/^drive-[a-z0-9-]+$/);
  });

  it('carriesAnAssertion is the whole gate, and is exported so the caller cannot re-derive it', () => {
    expect(carriesAnAssertion([step(false)])).toBe(false);
    expect(carriesAnAssertion([step(false), step(true)])).toBe(true);
  });

  // A `reticle_act { steps }` journey is one tape step, and its claims are on its sub-steps.
  it('saves a journey whose claims are on its sub-steps', () => {
    const journey: RecordedStep = {
      tool: ReticleTool.ACT_SEQUENCE,
      args: {
        steps: [
          { by: 'testid', value: 'add', action: 'click' },
          { by: 'testid', value: 'pay', action: 'click', expect: { kind: 'signal', name: 'paid' } },
        ],
      },
      stable: true,
    };
    expect(carriesAnAssertion([journey])).toBe(true);
    const { programs, outcome } = driveFlowsFrom({ steps: [journey] });
    expect(programs).toHaveLength(1);
    expect(outcome.unprovenSteps).toBeUndefined();
  });
});

/**
 * The login problem, which is what makes an ambient tape different from a recording somebody chose.
 *
 * A drive is a whole session: sign in, go somewhere, do a thing, go somewhere else. Saved whole, it
 * is ONE flow that begins at the login screen — and a suite of those fails from the second flow on,
 * because the app is already authenticated and the login steps no longer apply.
 *
 * MEASURED on the first implementation: 24 of 24 auto-captured flows embedded a login step and NONE
 * carried a `startPath`. `bench/harness/suite-rre.mjs` documents the same hazard and works around it
 * by recording its flows post-login by hand — this is that fix, done by the recorder.
 */
describe('a session that visited several routes becomes several flows', () => {
  const login = step(true, '/login');
  const compose = step(true, '/compose');
  const overview = step(true, '/overview');

  it('cuts the tape at route boundaries instead of saving one flow that starts at login', () => {
    const { programs } = driveFlowsFrom({
      steps: [login, compose, compose, overview],
    });
    expect(programs).toHaveLength(3);
    expect(programs.map((p) => p.startPath)).toEqual(['/login', '/compose', '/overview']);
    // The journey on /compose must NOT carry the login step — that is the whole bug.
    const composeFlow = programs.find((p) => '/compose' === p.startPath);
    expect(composeFlow?.steps).toHaveLength(2);
  });

  it('declares startPath, which is what makes a flow independent of the previous one', () => {
    // Replay navigates to `startPath` before step 1 (the FlowFile contract, flow-replay-run.ts), so
    // a segment that names its route does not care where the last flow left the tab.
    const { programs } = driveFlowsFrom({ steps: [compose, overview] });
    for (const program of programs) expect(program.startPath).toBeDefined();
  });

  it('never writes the recorder-internal route onto the saved steps', () => {
    const { programs } = driveFlowsFrom({ steps: [compose] });
    for (const s of programs[0]?.steps ?? []) {
      expect(s, 'route is how the tape was cut, not part of the flow').not.toHaveProperty('route');
    }
  });

  it('names each journey so two in one session do not overwrite each other', () => {
    const { programs } = driveFlowsFrom({ steps: [compose, overview] });
    expect(new Set(programs.map((p) => p.name)).size).toBe(2);
  });

  it('still drops a journey that proved nothing, and counts it', () => {
    const { programs, outcome } = driveFlowsFrom({
      steps: [step(false, '/idle'), compose],
    });
    expect(programs.map((p) => p.startPath)).toEqual(['/compose']);
    expect(outcome.unprovenSteps).toBe(1);
  });
});

/**
 * The name a human reads off the HUD.
 *
 * `drive-sdc991872-6d66-4adf-8780-f931c62905f9` is what the replay buttons rendered, twice, for two
 * different journeys — and `presenter-controls.ts` puts `flow.name` straight into `textContent`, so
 * that string IS the label. A session id is stable, which is the property the name was chosen for,
 * and it says nothing whatever about what the flow proves. Both are obtainable: lead with what was
 * PROVED, keep a short session discriminator so two journeys cannot collide.
 */
describe('a drive flow is named after what it proved, in words', () => {
  const proving = (expect_: Predicate, route?: string): TapeStep => ({
    tool: ReticleTool.ACT,
    args: { ref: 'e1', action: 'click' },
    stable: true,
    expect: expect_,
    ...(route === undefined ? {} : { route }),
  });

  // Named by request path and a hash ("drive-get-v1-runs-issues-c69f82"), the file said nothing.
  it('names the file from a sentence built from what the steps expect', () => {
    const name = driveFlowName(undefined, [proving({ kind: 'signal', name: 'auth:granted' })]);
    expect(name).toBe('drive-the-app-reports-auth-granted');
    expect(
      driveFlowName(undefined, [
        proving({ kind: 'net', method: 'POST', urlContains: '/api/login' }),
      ]),
    ).toBe('drive-a-post-request-to-api-login-is-made');
  });

  it('writes the sentence on the saved flow, marked as built rather than declared', () => {
    const { programs } = driveFlowsFrom({
      steps: [
        proving({ kind: 'net', method: 'POST', urlContains: '/api/login' }),
        proving({ kind: 'route', pathname: '/home' }),
      ],
    });
    expect(programs[0]?.intent).toBe(
      'A POST request to /api/login is made, then the page moves to /home',
    );
    expect(programs[0]?.intentDerived).toBe(true);
  });

  // A sentence and a route together made a name over the 64-character limit. The save refused it,
  // and session end dropped the flow with nothing said.
  it('keeps the name a valid flow name, with a long sentence and a long route', () => {
    const long = 'x'.repeat(200);
    expect(
      isValidFlowName(driveFlowName(undefined, [proving({ kind: 'text', contains: long })])),
    ).toBe(true);
    expect(
      isValidFlowName(
        driveFlowName('/admin/settings/billing?tab=invoices', [
          proving({ kind: 'state', path: 'modal.open', equals: false }),
        ]),
      ),
    ).toBe(true);
  });

  it('still carries the route, so two journeys in one session stay apart', () => {
    const a = driveFlowName('/deployments', [proving({ kind: 'signal', name: 'x:done' })]);
    const b = driveFlowName('/compose', [proving({ kind: 'signal', name: 'x:done' })]);
    expect(a).toContain('deployments');
    expect(b).toContain('compose');
    expect(a).not.toBe(b);
  });

  /*
   * One journey, one name, whichever session drove it. Two sessions used to get two files for the
   * same journey; the save now merges them (FlowStore.saveJourney), and a different journey that
   * lands on the same name is told apart there by its shape.
   */
  it('gives the same journey the same name from any session', () => {
    const args = ['/deployments', [proving({ kind: 'signal', name: 'x:done' })]] as const;
    expect(driveFlowName(...args)).toBe(driveFlowName(...args));
    expect(driveFlowName(...args)).not.toMatch(/tab|s1/);
  });

  it('is still a safe filename, whatever the claim contained', () => {
    const name = driveFlowName(undefined, [
      proving({ kind: 'signal', name: 'weird/../sig with spaces' }),
    ]);
    expect(name).toMatch(/^drive-[a-zA-Z0-9-]+$/);
  });

  // A drive on `/login?next=%2F` was saved as `drive-a-textbox-appears-login-next-2f` (#2631).
  it('names the route by its decoded path, without its query or fragment', () => {
    const textbox = [proving({ kind: 'element', query: { role: 'textbox' } })];
    expect(driveFlowName('/login?next=%2F', textbox)).toBe('drive-a-textbox-appears-login');
    const nested = driveFlowName('/login?next=%2F%3Ffoo', textbox);
    expect(nested).not.toMatch(/2f|3f|next|foo/);
    expect(driveFlowName('/settings/billing#invoices', textbox)).toBe(
      'drive-a-textbox-appears-settings-billing',
    );
    expect(driveFlowName('/order%20history', textbox)).toBe(
      'drive-a-textbox-appears-order-history',
    );
    expect(driveFlowName('/caf%C3%A9/menu', textbox)).toBe('drive-a-textbox-appears-cafe-menu');
    // Under a hash router the fragment path is the page, without its own query.
    expect(driveFlowName('/#/settings?tab=%2Fbilling', textbox)).toBe(
      'drive-a-textbox-appears-settings',
    );
    // An escape that does not decode keeps the path, and the name stays valid.
    expect(isValidFlowName(driveFlowName('/bad%E0%A4%A/page?x=1', textbox))).toBe(true);
    expect(driveFlowName('/?next=%2F', [])).toBe('drive-journey');
  });

  it('falls back to the route, then to a plain name, when nothing nameable was proved', () => {
    expect(driveFlowName('/settings', [])).toBe('drive-settings');
    expect(driveFlowName(undefined, [])).toBe('drive-journey');
  });
});

describe('a drive flow is named after why it was driven', () => {
  const intended = (intent: string): TapeStep => ({
    tool: ReticleTool.ACT,
    args: { ref: 'e1', action: 'click' },
    stable: true,
    expect: { kind: 'net', method: 'GET', urlContains: '/v1/issues' },
    intent,
  });

  it('leads with the intent the agent declared on the action, over what it proved', () => {
    expect(driveFlowName('/issues', [intended('Open an issue and close it')])).toBe(
      'drive-open-an-issue-and-close-it',
    );
  });

  it('carries the intent into the saved program, where the flow file picks it up', () => {
    const { programs } = driveFlowsFrom({ steps: [intended('Close an issue')] });
    expect(programs[0]?.steps[0]?.intent).toBe('Close an issue');
    expect(programs[0]?.name).toBe('drive-close-an-issue');
    expect(programs[0]?.intent).toBeUndefined();
  });
});

/*
 * Cutting at EVERY route change turned cart → shipping → payment into three one-page fragments, and
 * dropped each fragment with no expect — so the depth of a drive never survived into its flow. A
 * route change the previous action CAUSED is the same journey; only a jump the tape did not make
 * (a navigate between steps) or leaving a sign-in starts a new one.
 */
describe('a journey that moves across pages stays one flow', () => {
  const at = (route: string, endPage: string, expectIt = false, args = {}): RecordedStep => ({
    ...step(expectIt, route),
    endPage,
    args: { ref: 'e1', action: 'click', ...args },
  });

  it('keeps steps together when the previous action navigated to the next route', () => {
    const { programs, outcome } = driveFlowsFrom({
      steps: [at('/cart', '/shipping'), at('/shipping', '/payment'), at('/payment', '/done', true)],
    });
    expect(programs).toHaveLength(1);
    expect(programs[0]?.startPath).toBe('/cart');
    expect(programs[0]?.steps).toHaveLength(3);
    expect(outcome.unprovenSteps).toBeUndefined();
  });

  it('still cuts after a sign-in, even one that navigated onward', () => {
    const password = { action: 'fill', by: 'testid', value: 'password', args: { value: 'x' } };
    const { programs } = driveFlowsFrom({
      steps: [
        at('/login', '/login', false, password),
        at('/login', '/app', true),
        at('/app', '/app', true),
      ],
    });
    expect(programs.map((p) => p.startPath)).toEqual(['/login', '/app']);
  });

  // A sign-in sent as one reticle_act sequence carries its fills as sub-steps. Only a top-level
  // fill counted, so the journey after a sequence sign-in was saved behind the login form, and a
  // signed-in replay found no Username field: `unknown` on a working app.
  it('cuts after a sign-in made inside a sequence', () => {
    const signIn: RecordedStep = {
      ...step(true, '/auth'),
      endPage: '/',
      tool: 'reticle_act_sequence',
      args: {
        steps: [
          {
            by: 'role',
            value: 'textbox',
            name: 'Username',
            action: 'fill',
            args: { value: 'user' },
          },
          { by: 'role', value: 'textbox', name: 'Password', action: 'fill', args: { value: 'x' } },
          { by: 'role', value: 'button', name: 'Sign in', action: 'click', args: {} },
        ],
      },
    };
    const { programs } = driveFlowsFrom({ steps: [signIn, at('/', '/', true)] });
    expect(programs.map((p) => p.startPath)).toEqual(['/auth', '/']);
  });

  it('cuts where the route changed without the previous action causing it', () => {
    const { programs } = driveFlowsFrom({
      steps: [at('/a', '/a', true), at('/b', '/b', true)],
    });
    expect(programs.map((p) => p.startPath)).toEqual(['/a', '/b']);
  });
});
