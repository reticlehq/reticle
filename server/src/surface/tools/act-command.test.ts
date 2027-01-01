/**
 * The `type`/`value` spelling mix-up: `reticle_act` documents `{ text }` for type and `{ value }`
 * for fill/select, and agents write the wrong one (reticlehq/reticle#2126, second item). The
 * normalization maps a string `value` onto `text` for the `type` action, in the flat args and in
 * the nested `args` object, and leaves every other action untouched.
 */

import { describe, expect, it } from 'vitest';

import {
  ActionType,
  asRecord,
  type CommandResult,
  PasteRefusal,
  ReticleCommand,
} from '@reticlehq/core';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { ArtifactRootReason } from '@/memory/project/artifact-root.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';

import { actCommand } from './act-command.js';
import { normalizeTypeSpelling } from './type-spelling.js';
import type { ToolDeps } from './tools.js';

describe('normalizeTypeSpelling', () => {
  it('maps a flat string value to text for the type action', () => {
    const out = normalizeTypeSpelling({ ref: 'r1', action: 'type', value: 'hello' });
    expect(out).toEqual({ ref: 'r1', action: 'type', text: 'hello' });
  });

  it('maps a value nested inside args for the type action', () => {
    const out = normalizeTypeSpelling({
      ref: 'r1',
      action: 'type',
      args: { value: 'hello' },
    });
    expect(out).toEqual({ ref: 'r1', action: 'type', args: { text: 'hello' } });
  });

  it('keeps a non-string value alone so the browser refusal stays accurate', () => {
    const out = normalizeTypeSpelling({ ref: 'r1', action: 'type', value: 42 });
    expect(out).toEqual({ ref: 'r1', action: 'type', value: 42 });
  });

  it('keeps value when text is already set', () => {
    const out = normalizeTypeSpelling({
      ref: 'r1',
      action: 'type',
      text: 'explicit',
      value: 'fallback',
    });
    expect(out).toEqual({ ref: 'r1', action: 'type', text: 'explicit', value: 'fallback' });
  });

  it('leaves other actions untouched', () => {
    const step = { ref: 'r1', action: 'fill', value: 'hello' };
    expect(normalizeTypeSpelling(step)).toEqual(step);
  });
});

/** A session that records what `actCommand` sends to the page, and how many times. */
function harness(): {
  deps: ToolDeps;
  session: Session;
  sent: () => Record<string, unknown>;
  calls: () => number;
} {
  let sentArgs: Record<string, unknown> = {};
  let calls = 0;
  const session: Partial<Session> = {
    id: 'dispatch-pin',
    url: 'http://localhost:15999/',
    command: (_cmd, args): Promise<CommandResult> => {
      sentArgs = asRecord(args);
      calls += 1;
      return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result: {} });
    },
  };
  const sessions: Partial<SessionManager> = { resolve: () => session as Session };
  const deps = {
    fs: createNodeFileSystem(),
    reticleRoot: '/tmp/reticle-dispatch-pin/.reticle',
    sessions: sessions as SessionManager,
    artifactRootFor: () => ({
      root: '/tmp/reticle-dispatch-pin/.reticle',
      reason: ArtifactRootReason.MATCHED_PROJECT,
    }),
  } as unknown as ToolDeps;
  return { deps, session: session as Session, sent: () => sentArgs, calls: () => calls };
}

/**
 * Dispatch-level pin: whatever the map decides must be what the browser receives. A non-string
 * `value` reaches `session.command` exactly as the agent wrote it, so the browser's own refusal
 * keeps its accurate message (#2126).
 */
describe('actCommand type/value dispatch', () => {
  it('sends a non-string flat value to the browser unchanged', async () => {
    const { deps, session, sent } = harness();
    await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'r1',
      action: ActionType.TYPE,
      value: 42,
    });
    expect(sent()['value']).toBe(42);
    expect(sent()['text']).toBeUndefined();
  });

  it('sends a non-string nested value to the browser unchanged', async () => {
    const { deps, session, sent } = harness();
    await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'r1',
      action: ActionType.TYPE,
      args: { value: 42 },
    });
    expect(asRecord(sent()['args'])['value']).toBe(42);
    expect(asRecord(sent()['args'])['text']).toBeUndefined();
  });

  it('maps a string value onto text at the dispatch point', async () => {
    const { deps, session, sent } = harness();
    await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'r1',
      action: ActionType.TYPE,
      value: 'hello',
    });
    expect(sent()['text']).toBe('hello');
    expect(sent()['value']).toBeUndefined();
  });
});

/**
 * act, act_and_wait and act_sequence all dispatch through `actCommand`, so a malformed paste is
 * refused here, once, before the page receives it (#2285).
 */
describe('actCommand paste arguments', () => {
  it('refuses a paste with no text, and the page receives nothing', async () => {
    const { deps, session, calls } = harness();
    await expect(
      actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'r1',
        action: ActionType.PASTE,
        args: { type: 'text/plain' },
      }),
    ).rejects.toThrow(PasteRefusal.TEXT_REQUIRED);
    expect(calls()).toBe(0);
  });

  it('refuses a paste whose type is an empty string, and the page receives nothing', async () => {
    const { deps, session, calls } = harness();
    await expect(
      actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'r1',
        action: ActionType.PASTE,
        args: { text: 'a', type: '' },
      }),
    ).rejects.toThrow(PasteRefusal.TYPE_INVALID);
    expect(calls()).toBe(0);
  });

  it('sends a valid paste to the page with its args unchanged', async () => {
    const { deps, session, sent, calls } = harness();
    await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'r1',
      action: ActionType.PASTE,
      args: { text: 'a	b', confirmDangerous: true },
    });
    expect(calls()).toBe(1);
    expect(sent()['action']).toBe(ActionType.PASTE);
    expect(asRecord(sent()['args'])).toEqual({ text: 'a	b', confirmDangerous: true });
  });
});
