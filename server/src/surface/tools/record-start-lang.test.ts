/**
 * A recording keeps the page language it started on (#2278).
 *
 * Replay can tell a page in another language from a page that lost an element only if the flow
 * says which language it was recorded in.
 */
import { describe, expect, it } from 'vitest';
import { ReticleCommand, ReticleTool, type CommandResult } from '@reticlehq/core';
import { READ_TOOLS } from './read-tools.js';
import type { ToolDeps } from './tools.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';

const tool = (name: string) => {
  const t = READ_TOOLS.find((x) => x.name === name);
  if (t === undefined) {
    throw new Error(`no ${name}`);
  }
  return t;
};

function deps(session: Partial<Session>, recordings: RecordingStore): ToolDeps {
  return {
    sessions: { resolve: () => session as Session } as unknown as SessionManager,
    recordings,
  } as unknown as ToolDeps;
}

/**
 * A page whose `<html lang>` the test sets. The status snapshot answers with it, as the SDK does. The
 * HELLO the page sent at connect() is not read, so the test does not need one.
 */
function pageWithLang(): {
  session: Partial<Session>;
  setLang: (lang: string | undefined) => void;
} {
  let lang: string | undefined;
  const command = (name: string): Promise<CommandResult> =>
    Promise.resolve({
      kind: 'command_result',
      id: 'c',
      ok: name === ReticleCommand.SNAPSHOT,
      result: {
        status: { route: '/cart', title: 'Cart', ...(lang === undefined ? {} : { lang }) },
      },
    });
  const session: Partial<Session> = {
    id: 's1',
    url: 'http://localhost:3000/cart',
    elapsed: () => 100,
    eventsSince: () => [],
    command,
  };
  return { session, setLang: (next) => (lang = next) };
}

async function recordOn(session: Partial<Session>): Promise<{ startLang?: string }> {
  const recordings = new RecordingStore();
  await tool(ReticleTool.RECORD_START).handler(deps(session, recordings), {
    recordingName: 'trip',
  });
  const out = (await tool(ReticleTool.RECORD_STOP).handler(deps(session, recordings), {
    recordingName: 'trip',
  })) as { program: { startLang?: string } };
  return out.program;
}

describe('a recording keeps the page language', () => {
  it('saves the lang the page had when recording started', async () => {
    const { session, setLang } = pageWithLang();
    setLang('en');
    expect((await recordOn(session)).startLang).toBe('en');
  });

  it('saves no lang when the page sets none', async () => {
    const { session } = pageWithLang();
    expect(await recordOn(session)).not.toHaveProperty('startLang');
  });

  // The page connected with lang "en", then the app set "ar" before recording started. The in-page
  // recorder reads "ar", so the server must read "ar" too, or replay names a change that did not happen.
  it('saves the lang the app set after connect, not the one at connect', async () => {
    const { session, setLang } = pageWithLang();
    setLang('en');
    setLang('ar');
    expect((await recordOn(session)).startLang).toBe('ar');
  });
});
