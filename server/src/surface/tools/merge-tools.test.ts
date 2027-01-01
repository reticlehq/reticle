import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mergeTools, applyMerges } from './merge-tools.js';
import type { ToolDef, ToolDeps } from './tool-kit.js';
import { ReticleTool } from '@reticlehq/core';
import { MERGED_TOOLS, TOOLS } from './tools.js';

const deps = {} as ToolDeps;

function member(name: string, extra: Record<string, z.ZodType> = {}): ToolDef {
  return {
    name,
    description: `${name} desc`,
    inputSchema: extra,
    handler: (_d, args) => Promise.resolve({ ran: name, got: args }),
  };
}

describe('mergeTools (surface consolidation)', () => {
  const merged = mergeTools({
    name: 'reticle_baseline',
    description: 'baseline family',
    actions: {
      save: member('reticle_baseline_save', { name: z.string() }),
      list: member('reticle_baseline_list'),
      diff: member('reticle_diff', { against: z.string().optional() }),
    },
  });

  it('advertises ONE tool with an action enum covering every member', () => {
    expect(merged.name).toBe('reticle_baseline');
    const action = merged.inputSchema['action'];
    expect(action).toBeDefined();
    expect(() =>
      z.object({ action: action as z.ZodTypeAny }).parse({ action: 'save' }),
    ).not.toThrow();
    expect(() => z.object({ action: action as z.ZodTypeAny }).parse({ action: 'nope' })).toThrow();
  });

  it('routes each action to its ORIGINAL handler, unmodified', async () => {
    expect(await merged.handler(deps, { action: 'save', name: 'x' })).toEqual({
      ran: 'reticle_baseline_save',
      got: { action: 'save', name: 'x' },
    });
    expect(await merged.handler(deps, { action: 'list' })).toMatchObject({
      ran: 'reticle_baseline_list',
    });
    expect(await merged.handler(deps, { action: 'diff' })).toMatchObject({ ran: 'reticle_diff' });
  });

  it('unions member fields and makes them optional (one schema serves every action)', () => {
    // `name` is required on save but absent on list — merged it must be optional or list breaks.
    expect(merged.inputSchema['name']?.isOptional()).toBe(true);
    expect(merged.inputSchema['against']?.isOptional()).toBe(true);
  });

  it('returns a legible error (never throws) for an unknown action', async () => {
    const out = (await merged.handler(deps, { action: 'bogus' })) as {
      error?: string;
      expected?: string[];
    };
    expect(out.error).toContain('bogus');
    expect(out.expected).toEqual(['save', 'list', 'diff']);
  });
});

describe('applyMerges (assembly-point consolidation)', () => {
  const raw: ToolDef[] = [
    member('reticle_act'),
    member('reticle_baseline_save', { name: z.string() }),
    member('reticle_baseline_list'),
    member('reticle_diff'),
    member('reticle_run_record'),
  ];
  const plans = [
    {
      name: 'reticle_baseline',
      description: 'baseline family',
      members: {
        save: 'reticle_baseline_save',
        list: 'reticle_baseline_list',
        diff: 'reticle_diff',
      },
    },
  ];

  it('drops members + retired names and appends one merged tool (net surface shrink)', () => {
    const out = applyMerges(raw, plans, ['reticle_run_record']);
    const names = out.map((t) => t.name);
    expect(names).toContain('reticle_act'); // untouched
    expect(names).toContain('reticle_baseline'); // merged
    expect(names).not.toContain('reticle_baseline_save');
    expect(names).not.toContain('reticle_diff');
    expect(names).not.toContain('reticle_run_record'); // retired
    expect(out).toHaveLength(2); // 5 → 2
  });

  it('the merged tool still reaches every original handler', async () => {
    const out = applyMerges(raw, plans);
    const baseline = out.find((t) => 'reticle_baseline' === t.name);
    expect(await baseline?.handler(deps, { action: 'diff' })).toMatchObject({
      ran: 'reticle_diff',
    });
  });

  it('throws on a plan naming a member that does not exist (a typo must not silently drop capability)', () => {
    expect(() =>
      applyMerges(raw, [{ name: 'x', description: 'd', members: { a: 'reticle_nope' } }]),
    ).toThrow(/unknown member tool/);
  });
});

/**
 * A parameter of a SIBLING action is refused, not dropped (#1536).
 *
 * The SDK checks unknown keys against the union of every action's parameters, so these passed and
 * reached a handler that never reads them: `verify { action: "change", names }` replayed every
 * affected flow, and `look { action: "page", limit }` returned the whole tree.
 */
describe('a key that belongs to another action of the same tool', () => {
  const tool = (surface: readonly ToolDef[], name: string): ToolDef => {
    const found = surface.find((t) => t.name === name);
    if (found === undefined) throw new Error(`${name} is not on this surface`);
    return found;
  };
  const refusal = (call: Promise<unknown>): Promise<string> =>
    call.then(
      () => '',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );

  it('is refused on verify { action: "change" }, naming the action that takes it', async () => {
    const said = await refusal(
      tool(TOOLS, ReticleTool.VERIFY).handler(deps, {
        action: 'change',
        files: ['src/a.tsx'],
        names: ['one-flow'],
      }),
    );
    expect(said).toContain('`names`');
    expect(said).toContain('NOT applied');
    expect(said).toContain('`names` is a parameter of action "flows"');
  });

  /*
   * The refusal once named the other action but not what to do. For `session { action: "yield" }`
   * that action was "end", which ends the session for good. A yield now takes `claim` and `summary`
   * (yield-takes-a-summary.test.ts), so this test uses a key that is still refused.
   */
  it('says how to go on: call the action that takes the keys, or call again without them', async () => {
    const said = await refusal(
      tool(TOOLS, ReticleTool.VERIFY).handler(deps, {
        action: 'change',
        files: ['src/a.tsx'],
        names: ['one-flow'],
      }),
    );
    expect(said).toContain('Call reticle_verify { action: "flows" } to use them');
    expect(said).toContain('or call action "change" again without them');
  });

  // `limit` is the page's own key since 4.0 (snapshot-limit.test.ts); `by` is still find's alone.
  it('is refused on look { action: "page" }', async () => {
    const said = await refusal(
      tool(MERGED_TOOLS, ReticleTool.LOOK).handler(deps, { action: 'page', by: 'testid' }),
    );
    expect(said).toContain('`by` is a parameter of action "find"');
  });

  it('leaves the action’s own keys and the shared sessionId alone', async () => {
    const merged = mergeTools({
      name: 'reticle_pair',
      description: 'two',
      actions: {
        one: member('a', { only: z.string().optional(), sessionId: z.string().optional() }),
        two: member('b', { other: z.string().optional() }),
      },
    });
    await expect(
      merged.handler(deps, { action: 'two', other: 'x', sessionId: 's1' }),
    ).resolves.toMatchObject({ ran: 'b' });
    await expect(merged.handler(deps, { action: 'two', only: 'x' })).rejects.toThrow(
      '`only` is a parameter of action "one"',
    );
  });
});

/*
 * #2144. Two actions bound one field differently, and the merged tool kept only the first bound.
 * `reticle_assert { action: "now" }` caps `timeout_ms` at one request; `action: "wait"` takes up to
 * 600000 and answers `resume_ms` for the rest. The merged schema kept the cap of "now", so every wait
 * longer than one request was refused, and `reticle verify --expect --timeout 120000` printed
 * `verified: unknown`.
 */
describe('a field two actions bound differently', () => {
  const merged = mergeTools({
    name: 'reticle_pair',
    description: 'two',
    actions: {
      short: member('a', { timeout_ms: z.number().max(10).optional() }),
      long: member('b', { timeout_ms: z.number().max(100).optional() }),
    },
    defaultAction: 'short',
  });
  const accepts = (value: unknown): boolean =>
    z.object(merged.inputSchema).safeParse({ timeout_ms: value }).success;

  it('advertises a schema that takes the value either action takes', () => {
    expect(accepts(50)).toBe(true);
    expect(accepts(5)).toBe(true);
    expect(accepts(500), 'no action takes it').toBe(false);
  });

  it('gives each action its own bound', async () => {
    await expect(merged.handler(deps, { action: 'long', timeout_ms: 50 })).resolves.toMatchObject({
      ran: 'b',
    });
    await expect(merged.handler(deps, { action: 'short', timeout_ms: 50 })).rejects.toThrow(
      /invalid parameter for reticle_pair \{ action: "short" \}: timeout_ms/,
    );
  });

  it('checks a bare call against its default action', async () => {
    await expect(merged.handler(deps, { timeout_ms: 50 })).rejects.toThrow('timeout_ms');
    await expect(merged.handler(deps, { timeout_ms: 5 })).resolves.toMatchObject({ ran: 'a' });
  });

  it('lets reticle_assert { action: "wait" } take a wait longer than one request', async () => {
    const assert = MERGED_TOOLS.find((t) => t.name === ReticleTool.ASSERT);
    if (assert === undefined) {
      throw new Error('reticle_assert is not on the merged surface');
    }
    const asked = { predicate: { kind: 'text', contains: 'x' }, timeout_ms: 120_000 };
    expect(z.object(assert.inputSchema).safeParse({ action: 'wait', ...asked }).success).toBe(true);
    await expect(assert.handler(deps, { action: 'now', ...asked })).rejects.toThrow('timeout_ms');
  });
});
