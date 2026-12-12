import { describe, expect, it, vi } from 'vitest';
import { ActionType } from '@reticlehq/core';
import type { Session } from '@/portal/session/session.js';
import type { SuccessorClock, SuccessorRegistry } from '@/portal/session/session-successor.js';
import { SESSION_DISCONNECTED_REASON } from '@/portal/session/facts/session-replaced.js';
import { SessionReplacedError } from '@/portal/session/page-commands/pending-commands.js';
import { resolveActTargetFollowing } from './act-target.js';

/**
 * #1245: the target lookup that runs before an act is a READ, so a reconnect landing in the middle
 * of it must be followed onto the successor, the same way the act dispatch already is, instead of
 * reaching the agent as a bare "session disconnected".
 */

const ORIGIN = 'http://localhost:3000';
const ARGS = {
  target: { role: 'textbox', name: 'Email' },
  action: ActionType.FILL,
  timeout_ms: 0,
};

function fakeSession(
  id: string,
  command: () => Promise<unknown>,
): { session: Session; command: ReturnType<typeof vi.fn> } {
  const mock = vi.fn(command);
  const session = {
    id,
    url: `${ORIGIN}/login`,
    command: mock,
    staleMs: () => 0,
    agentIdleMs: () => 0,
  } as unknown as Session;
  return { session, command: mock };
}

const answers = (ref: string) => (): Promise<unknown> =>
  Promise.resolve({
    ok: true,
    result: { elements: [{ ref, role: 'textbox', name: 'Email' }] },
  });

const disconnects = (error: Error) => (): Promise<unknown> => Promise.reject(error);

/** A registry whose same-id entry is already the reconnected session. */
function registryWith(successor: Session | undefined): SuccessorRegistry {
  return {
    get: () => successor,
    all: () => (successor === undefined ? [] : [successor]),
  };
}

/** Time only moves when the follower sleeps, so a missing successor ends the wait at once. */
function fakeClock(): SuccessorClock {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
  };
}

describe('resolveActTargetFollowing — a reconnect mid-lookup is followed (#1245)', () => {
  it('re-asks a plain "session disconnected" on the successor and returns that session', async () => {
    const { session: departed } = fakeSession(
      's1',
      disconnects(new Error(SESSION_DISCONNECTED_REASON)),
    );
    const { session: successor } = fakeSession('s1', answers('e7'));
    const out = await resolveActTargetFollowing(
      registryWith(successor),
      departed,
      ARGS,
      undefined,
      1_000,
      fakeClock(),
    );
    expect(out.session).toBe(successor);
    expect(out).toMatchObject({ kind: 'ref', ref: 'e7' });
  });

  it('follows a typed replacement the same way', async () => {
    const { session: departed } = fakeSession(
      's1',
      disconnects(new SessionReplacedError('replaced')),
    );
    const { session: successor } = fakeSession('s1', answers('e9'));
    const out = await resolveActTargetFollowing(
      registryWith(successor),
      departed,
      ARGS,
      undefined,
      1_000,
      fakeClock(),
    );
    expect(out.session).toBe(successor);
    expect(out).toMatchObject({ kind: 'ref', ref: 'e9' });
  });

  it('rethrows the original error when no successor arrives within the grace', async () => {
    const { session: departed } = fakeSession(
      's1',
      disconnects(new Error(SESSION_DISCONNECTED_REASON)),
    );
    await expect(
      resolveActTargetFollowing(
        registryWith(undefined),
        departed,
        ARGS,
        undefined,
        100,
        fakeClock(),
      ),
    ).rejects.toThrow(SESSION_DISCONNECTED_REASON);
  });

  it('does not swallow an error that is not the document going away', async () => {
    const { session: departed } = fakeSession('s1', disconnects(new Error('boom')));
    const { session: successor, command: successorCommand } = fakeSession('s1', answers('e7'));
    await expect(
      resolveActTargetFollowing(
        registryWith(successor),
        departed,
        ARGS,
        undefined,
        1_000,
        fakeClock(),
      ),
    ).rejects.toThrow('boom');
    expect(successorCommand).not.toHaveBeenCalled();
  });

  it('answers on the session it was given when nothing goes wrong', async () => {
    const { session: live } = fakeSession('s1', answers('e3'));
    const out = await resolveActTargetFollowing(
      registryWith(undefined),
      live,
      ARGS,
      undefined,
      1_000,
      fakeClock(),
    );
    expect(out.session).toBe(live);
    expect(out).toMatchObject({ kind: 'ref', ref: 'e3' });
  });
});
