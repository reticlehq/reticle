import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import type { ToolDeps } from './tools.js';
import {
  desktopBackendClaims,
  pinSession,
  reticleToolset,
  requestMustSucceed,
} from './harness-toolset.js';

/** The dependency bag is never reached: every assertion here is about the ADVERTISED surface. */
const NO_DEPS = {} as unknown as ToolDeps;

function names(options?: Parameters<typeof reticleToolset>[1]): string[] {
  return reticleToolset(NO_DEPS, options).tools.map((tool) => tool.name);
}

describe('the surface the harness drives', () => {
  it('is the one a user gets, so what a drive proves is what an agent could prove', () => {
    expect(names()).toContain(ReticleTool.ACT_AND_WAIT);
    expect(names()).toContain(ReticleTool.SNAPSHOT);
    expect(names()).toContain(ReticleTool.OBSERVE);
  });

  it('adds recording, because an unrecorded drive has to be paid for again every run', () => {
    expect(names()).toContain(ReticleTool.RECORD);
    expect(names()).toContain(ReticleTool.FLOW_SAVE);
  });

  /** A drive told to scroll to a counter below the fold had nothing to scroll with. */
  it('can scroll, so content below the fold is reachable', () => {
    expect(names()).toContain(ReticleTool.SCROLL_TO);
  });

  it('drops the human feedback channel, which a looping model would drown', () => {
    expect(names()).not.toContain(ReticleTool.FEEDBACK);
  });

  it('never asks the model for the session it was given', () => {
    const advertised = reticleToolset(NO_DEPS, { sessionId: 'tab-1' }).tools;
    for (const tool of advertised) {
      const properties = tool.inputSchema['properties'];
      expect(Object.keys(properties as Record<string, unknown>)).not.toContain('sessionId');
    }
  });

  it('advertises real JSON Schema, because a model cannot call a shape it cannot read', () => {
    const snapshot = reticleToolset(NO_DEPS).tools.find(
      (tool) => ReticleTool.SNAPSHOT === tool.name,
    );
    expect(snapshot?.inputSchema['type']).toBe('object');
    expect(snapshot?.inputSchema['properties']).toBeTypeOf('object');
  });

  it('keeps the recursive predicate whole — it is the argument that proves things', () => {
    const actAndWait = reticleToolset(NO_DEPS).tools.find(
      (tool) => ReticleTool.ACT_AND_WAIT === tool.name,
    );
    // Inlining a recursive schema is impossible, so a converter forbidden to emit `$ref` degrades
    // `until` to `any` — and the model is then guessing the one shape that decides a verdict.
    expect(JSON.stringify(actAndWait?.inputSchema)).toContain('$ref');
  });

  it('honours an explicit subset, for a drive with one job', () => {
    expect(names({ only: [ReticleTool.SNAPSHOT] })).toEqual([ReticleTool.SNAPSHOT]);
  });
});

describe('a locked drive, run for the platform', () => {
  it('reaches only the tab it was given', async () => {
    const locked = reticleToolset(NO_DEPS, { sessionId: 'tab-1', locked: true });
    expect(locked.tools.map((tool) => tool.name)).toContain(ReticleTool.ACT_AND_WAIT);
    for (const name of [
      ReticleTool.SESSIONS,
      ReticleTool.LEASE_ACQUIRE,
      ReticleTool.FLOW_DELETE,
      ReticleTool.VERIFY,
      ReticleTool.SCREENSHOT,
    ]) {
      expect(await locked.invoke(name, {})).toMatchObject({ error: `unknown tool ${name}` });
      expect(await locked.invoke(ReticleTool.RUN, { tool: name, args: {} })).toMatchObject({
        error: `unknown tool ${name}`,
      });
    }
  });
});

describe('pinning the drive to its own tab', () => {
  it('stamps the session the drive opened onto every call', () => {
    expect(pinSession({ ref: 'e1' }, 'tab-1')).toEqual({ ref: 'e1', sessionId: 'tab-1' });
  });

  it('leaves a deliberate cross-tab call alone', () => {
    expect(pinSession({ sessionId: 'other' }, 'tab-1')).toEqual({ sessionId: 'other' });
  });

  it('overrides a named tab when locked, so a remote caller cannot reach another one', () => {
    expect(pinSession({ sessionId: 'other' }, 'tab-1', true)).toEqual({ sessionId: 'tab-1' });
  });

  it('changes nothing when the drive pinned no session', () => {
    expect(pinSession({ ref: 'e1' }, undefined)).toEqual({ ref: 'e1' });
  });
});

/**
 * Reported from a chat-requested drive of a Tauri app: the platform claimed "the app POSTs to its
 * backend" for Add, the app made its call over IPC (`ipc://add_todo` → 200), and the step was graded
 * `no`. A desktop app's backend IS its IPC; the claim means the call, so the call is what is checked.
 */
describe('a backend claim on a desktop app', () => {
  it('reads a mutating request as the IPC call, wherever the claim sits', () => {
    const args = {
      ref: 'e11',
      until: { kind: 'anyOf', predicates: [{ kind: 'net', method: 'POST' }, { kind: 'signal' }] },
      steps: [{ ref: 'e2', expect: { kind: 'net', method: 'patch', urlContains: 'todo' } }],
    };
    expect(desktopBackendClaims(args)).toEqual({
      ref: 'e11',
      until: { kind: 'anyOf', predicates: [{ kind: 'net', method: 'ipc' }, { kind: 'signal' }] },
      steps: [{ ref: 'e2', expect: { kind: 'net', method: 'ipc', urlContains: 'todo' } }],
    });
  });

  it('leaves a read, an unbound request and every other kind alone', () => {
    const args = {
      until: {
        kind: 'allOf',
        predicates: [
          { kind: 'net', method: 'GET' },
          { kind: 'net' },
          { kind: 'route', pathname: '/' },
        ],
      },
    };
    expect(desktopBackendClaims(args)).toEqual(args);
  });
});

/*
 * A Harness sign-in whose `POST /api/login` answered 401 was counted as a check that held: the
 * declared request "went out", and a net claim with no status is met by any answer. A request the
 * Harness declares is one that must succeed, unless it names the status it expects.
 */
describe('a request the Harness declares', () => {
  it('must succeed, unless the claim names a status', () => {
    expect(
      requestMustSucceed({ until: { kind: 'net', method: 'POST', urlContains: '/api/login' } }),
    ).toEqual({ until: { kind: 'net', method: 'POST', urlContains: '/api/login', ok: true } });
    const named = { until: { kind: 'net', method: 'POST', status: 401 } };
    expect(requestMustSucceed(named)).toEqual(named);
    const stopped = { until: { kind: 'net', method: 'POST', cancelled: true } };
    expect(requestMustSucceed(stopped)).toEqual(stopped);
    const text = { predicate: { kind: 'text', contains: 'Saved' } };
    expect(requestMustSucceed(text)).toEqual(text);
    expect(requestMustSucceed({ predicate: { kind: 'net', method: 'GET' } })).toEqual({
      predicate: { kind: 'net', method: 'GET', ok: true },
    });
  });
});
