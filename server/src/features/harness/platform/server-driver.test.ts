import { describe, expect, it } from 'vitest';
import { DriveStoppedError, runHarness, type HarnessToolset } from '../harness.js';
import {
  DRIVE_HEADER,
  platformHeaders,
  ServerHarnessError,
  serverDriver,
  serverOptionsFromEnv,
} from './server-driver.js';

const toolset = (seen: string[]): HarnessToolset => ({
  tools: [{ name: 'reticle_act_and_wait', description: 'act', inputSchema: { type: 'object' } }],
  invoke: (name, args) => {
    seen.push(`${name}:${JSON.stringify(args)}`);
    return Promise.resolve({ verified: 'yes' });
  },
});

function platform(script: Record<string, (body: Record<string, unknown>) => unknown>) {
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    const path = new URL(url).pathname;
    const body = (init.body === undefined ? {} : JSON.parse(init.body as string)) as Record<
      string,
      unknown
    >;
    asked.push({ path, body });
    const answer = (script[path] ?? (() => ({ status: 404 })))(body);
    const status = (answer as { status?: number }).status;
    return Promise.resolve(
      'number' === typeof status
        ? new Response('{}', { status })
        : new Response(JSON.stringify(answer), { status: 200 }),
    );
  };
  return { asked, fetch };
}

describe('the platform drives, this machine executes', () => {
  it('starts a run, executes each call the platform chooses, and reports the outcomes back', async () => {
    const { asked, fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_1' }),
      '/v1/harness/runs/hr_1/turn': (body) =>
        0 === body['turn']
          ? {
              turn: 0,
              calls: [{ id: 't1', name: 'reticle_act_and_wait', args: { ref: 'e1' } }],
              text: 'clicking',
              done: false,
              status: 'running',
            }
          : {
              turn: 1,
              calls: [],
              text: 'ok',
              done: true,
              status: 'finished',
              summary: 'proved',
              // As the platform does: a replayed reply (any later turn) carries no spend.
              ...(1 === body['turn']
                ? { usage: { input: 10, output: 2, cacheRead: 5, cacheWrite: 0 } }
                : {}),
            },
    });
    const executed: string[] = [];
    const result = await runHarness(
      serverDriver({ url: 'https://p.test', apiKey: 'rk_live_x', persona: 'a shopper', fetch }),
      toolset(executed),
    );
    expect(executed).toEqual(['reticle_act_and_wait:{"ref":"e1"}']);
    expect(result.stopReason).toBe('finished');
    expect(result.summary).toBe('proved');
    expect(result.usage).toEqual({ input: 10, output: 2, cacheRead: 5, cacheWrite: 0 });
    expect(asked[0]?.body).toMatchObject({ persona: 'a shopper' });
    // The second turn carried exactly the outcome of the call it was asked to make.
    expect(asked[2]?.body).toMatchObject({
      turn: 1,
      outcomes: [{ id: 't1', name: 'reticle_act_and_wait', result: { verified: 'yes' } }],
    });
  });

  // Map first: the engine looks a goal up in the survey instead of finishing where it stands.
  it("sends the daemon's survey of the app when the run starts", async () => {
    const { asked, fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_map' }),
      '/v1/harness/runs/hr_map/turn': () => ({
        turn: 0,
        calls: [],
        text: '',
        done: true,
        status: 'finished',
      }),
    });
    const siteMap = { pages: [{ route: '/overview', texts: ['Impact'], controls: [] }] };
    await runHarness(
      serverDriver({ url: 'https://p.test', apiKey: 'rk_live_x', siteMap, fetch }),
      toolset([]),
    );
    expect(asked[0]?.body).toMatchObject({ siteMap });
  });

  it('carries the credits the platform says the run spent onto the drive', async () => {
    const { fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_2' }),
      '/v1/harness/runs/hr_2/turn': () => ({
        turn: 0,
        calls: [],
        text: '',
        done: true,
        status: 'finished',
        creditsSpent: 3,
      }),
    });
    const result = await runHarness(
      serverDriver({ url: 'https://p.test', apiKey: 'rk_live_x', fetch }),
      toolset([]),
    );
    expect(result.creditsSpent).toBe(3);
  });

  it('carries the claimed answer when the platform finishes a question drive (#2862)', async () => {
    const { fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_ans' }),
      '/v1/harness/runs/hr_ans/turn': () => ({
        turn: 0,
        calls: [],
        text: '',
        done: true,
        status: 'finished',
        summary: 'read top story',
        answer: 'Show HN: Proof',
      }),
    });
    const result = await runHarness(
      serverDriver({ url: 'https://p.test', apiKey: 'rk_live_x', fetch }),
      toolset([]),
    );
    expect(result.answer).toBe('Show HN: Proof');
  });

  // Night 7: a drive the daemon ended itself (its goal was on the page) reported creditsSpent: 0
  // while the workspace spent 3.5. The platform said the spend only on a turn it ended; the run's
  // own record has it either way.
  it('asks the platform what the run spent when the drive ended here, not there', async () => {
    const { asked, fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_3' }),
      '/v1/harness/runs/hr_3/turn': (body) => ({
        turn: body['turn'],
        calls: [
          { id: `t${String(body['turn'])}`, name: 'reticle_act_and_wait', args: { ref: 'e1' } },
        ],
        text: '',
        done: false,
        status: 'running',
      }),
      '/v1/harness/runs/hr_3': () => ({ runId: 'hr_3', creditsSpent: 3.5 }),
    });
    const result = await runHarness(
      serverDriver({ url: 'https://p.test', apiKey: 'rk_live_x', fetch }),
      toolset([]),
      { maxSteps: 2 },
    );
    expect(result.stopReason).toBe('budget');
    expect(result.creditsSpent).toBe(3.5);
    expect(asked.at(-1)?.path).toBe('/v1/harness/runs/hr_3');
  });

  /** The Harness decides on the platform; a password it types must never travel there. */
  it('sends a secret field by name only, and fills in its value on this machine', async () => {
    const { asked, fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_1' }),
      '/v1/harness/runs/hr_1/turn': (body) =>
        0 === body['turn']
          ? {
              turn: 0,
              calls: [
                {
                  id: 't1',
                  name: 'reticle_act_and_wait',
                  args: {
                    ref: 'e6',
                    action: 'fill',
                    args: { value: 'reticle-secret:auth-password' },
                  },
                },
              ],
              text: 'signing in',
              done: false,
              status: 'running',
            }
          : { turn: 1, calls: [], text: 'ok', done: true, status: 'finished', summary: 'in' },
    });
    const executed: string[] = [];
    await runHarness(
      serverDriver({
        url: 'https://p.test',
        apiKey: 'k',
        fetch,
        env: { RETICLE_SECRET_AUTH_PASSWORD: 'hunter2' },
      }),
      toolset(executed),
    );
    expect(executed[0]).toContain('hunter2');
    expect(asked[0]?.body['secrets']).toEqual(['AUTH_PASSWORD']);
    expect(JSON.stringify(asked)).not.toContain('hunter2');
  });

  it('says why the platform refused', async () => {
    const { fetch } = platform({ '/v1/harness/runs': () => ({ status: 402 }) });
    const result = await runHarness(
      serverDriver({
        url: 'https://p.test',
        apiKey: 'k',
        fetch,
      }),
      toolset([]),
    );
    expect(result.stopReason).toBe('broken');
    expect(result.error).toContain('402');
  });
});

describe('a platform refusal part-way through a drive', () => {
  const FREE_USED =
    'Your 10 free credits are used. Add a card to start your 14-day trial with 500 credits, in Settings → Plan.';
  /** One proving turn, then the refusal on the next. */
  const cutOff = (status: number, body: unknown) => {
    const answers = [
      { status: 201, body: { runId: 'hr_1' } },
      {
        status: 200,
        body: {
          turn: 0,
          calls: [{ id: 't1', name: 'reticle_act_and_wait', args: { ref: 'e1', until: {} } }],
          text: '',
          done: false,
          status: 'running',
        },
      },
      { status, body },
    ];
    return serverDriver({
      url: 'https://p.test',
      apiKey: 'k',
      fetch: () => {
        const next = answers.shift() ?? { status: 500, body: {} };
        return Promise.resolve(new Response(JSON.stringify(next.body), { status: next.status }));
      },
    });
  };

  it("carries the card wall's own message (402 needs_card, a flat body), and never reaches its goal", async () => {
    const result = await runHarness(
      cutOff(402, { error: 'needs_card', capability: 'hosted-runner', message: FREE_USED }),
      toolset([]),
    );
    expect(result.stopReason).toBe('broken');
    // The platform's own words, after the lead its code picks.
    expect(result.error).toContain(FREE_USED);
    expect(result.proved, 'a check held before the cut-off').toBe(true);
    expect(result.goalMet).toBe(false);
  });

  it.each([
    [402, 'upgrade_required', "This month's credits are used."],
    [401, 'unauthorized', 'bad key'],
    [403, 'forbidden', 'not your project'],
    [429, 'rate_limited', 'slow down'],
    [500, 'internal', 'boom'],
    [502, 'provider_failed', 'the provider answered 503'],
  ])('a %i ends the drive broken, unmet, with the message', async (status, code, message) => {
    const result = await runHarness(cutOff(status, { error: { code, message } }), toolset([]));
    expect(result.stopReason).toBe('broken');
    expect(result.error).toBe(message);
    expect(result.goalMet).toBe(false);
  });
});

describe('a run the platform ended as failed', () => {
  it('breaks the drive with the platform summary as the reason', async () => {
    const reason = 'could not drive the app: no connected session';
    const { fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_gone' }),
      '/v1/harness/runs/hr_gone/turn': () => ({
        turn: 0,
        calls: [],
        text: '',
        done: true,
        status: 'failed',
        summary: reason,
      }),
    });
    const result = await runHarness(
      serverDriver({ url: 'https://p.test', apiKey: 'k', fetch }),
      toolset([]),
    );
    expect(result.stopReason).toBe('broken');
    expect(result.error).toBe(reason);
    expect(result.goalMet).toBe(false);
  });
});

describe('autonomous driving switched off mid-run', () => {
  it('ends the drive as stopped, not broken', async () => {
    const answers = [
      { status: 201, body: { runId: 'hr_1' } },
      { status: 409, body: { error: { code: 'harness_off', message: 'switched off' } } },
    ];
    const driver = serverDriver({
      url: 'https://p.test',
      apiKey: 'k',
      fetch: () => {
        const next = answers.shift() ?? { status: 500, body: {} };
        return Promise.resolve(new Response(JSON.stringify(next.body), { status: next.status }));
      },
    });
    await expect(driver.turn({ system: '', tools: [], history: [] })).rejects.toBeInstanceOf(
      DriveStoppedError,
    );
  });
});

describe('a free drive names itself on every call', () => {
  it('reads the drive id from the environment and sends it as a header on each turn', async () => {
    const headers: string[] = [];
    const fetch = (url: string, init: RequestInit): Promise<Response> => {
      headers.push(String(new Headers(init.headers).get(DRIVE_HEADER)));
      const done = new URL(url).pathname.endsWith('/turn');
      return Promise.resolve(
        new Response(
          JSON.stringify(
            done
              ? { turn: 0, calls: [], text: '', done: true, status: 'finished' }
              : { runId: 'hr_free' },
          ),
          { status: 200 },
        ),
      );
    };
    const platform = serverOptionsFromEnv({
      RETICLE_API_KEY: 'rk_live_x',
      RETICLE_CLOUD_URL: 'https://p.test',
      RETICLE_DRIVE_ID: 'drv_1',
    });
    expect(platform?.driveId).toBe('drv_1');
    if (platform === undefined) return;
    await runHarness(serverDriver({ ...platform, fetch }), toolset([]));
    expect(headers.length).toBeGreaterThan(1);
    expect(new Set(headers)).toEqual(new Set(['drv_1']));
  });

  it('sends no drive header when no free drive was granted', () => {
    expect(platformHeaders({ apiKey: 'k' })[DRIVE_HEADER]).toBeUndefined();
  });
});

/*
 * The platform holds the conversation, so what somebody says to a running drive has to travel on
 * the turn: kept only in local history, the platform's model never heard it.
 */
describe('a word to a running drive', () => {
  it('rides the next turn as `say`, once, and is absent when nobody spoke', async () => {
    const { asked, fetch } = platform({
      '/v1/harness/runs': () => ({ runId: 'hr_2' }),
      '/v1/harness/runs/hr_2/turn': (body) => ({
        turn: body['turn'],
        calls:
          0 === body['turn']
            ? [{ id: 't1', name: 'reticle_act_and_wait', args: { ref: 'e1' } }]
            : [],
        text: '',
        done: 0 !== body['turn'],
        status: 'running',
      }),
    });
    let said = ['open the refund page'];
    await runHarness(serverDriver({ url: 'https://p.test', apiKey: 'k', fetch }), toolset([]), {
      inbox: () => {
        const taken = said;
        said = [];
        return taken;
      },
    });
    const turns = asked.filter((a) => a.path.endsWith('/turn')).map((a) => a.body);
    expect(turns[0]?.['say']).toEqual(['open the refund page']);
    expect(turns[1] !== undefined && 'say' in turns[1]).toBe(false);
  });
});

// A drive broke with "fetch failed" when the platform restarted during it (a deploy). The one retry
// came at once, while the platform was still down, so the restart ended a drive that could go on.
describe('a platform that is down for a moment', () => {
  it('asks again after a wait, and the drive goes on', async () => {
    let down = 3;
    const waits: number[] = [];
    const driver = serverDriver({
      url: 'https://p.test',
      apiKey: 'k',
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      fetch: (url) => {
        if (new URL(url).pathname.endsWith('/turn') && 0 < down) {
          down -= 1;
          return Promise.reject(new TypeError('fetch failed'));
        }
        const body = url.endsWith('/turn')
          ? { turn: 0, calls: [], text: 'ok', done: false }
          : { runId: 'hr_1' };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      },
    });
    const reply = await driver.turn({ system: '', tools: [], history: [] });
    expect(reply.text).toBe('ok');
    expect(waits.length).toBe(3);
  });

  it('does not ask again after a refusal', async () => {
    let asked = 0;
    const driver = serverDriver({
      url: 'https://p.test',
      apiKey: 'k',
      sleep: () => Promise.resolve(),
      fetch: () => {
        asked += 1;
        return Promise.resolve(new Response('{}', { status: 500 }));
      },
    });
    await expect(driver.turn({ system: '', tools: [], history: [] })).rejects.toBeInstanceOf(
      ServerHarnessError,
    );
    expect(asked).toBe(1);
  });
});
