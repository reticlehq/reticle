/**
 * `attrs` PROJECTS attribute values, it never filters on them.
 *
 * Field report (#1057): on an element rendering `data-status="running"`, all three of
 * `attrs:["data-status=running"]`, `["data-status=complete"]` and `["data-status=bogusvalue"]`
 * returned `verified:"yes"` at presence grade — the reporter asserted a pipeline stage had reached
 * `complete` and got a pass while it was still running. `projectAttrs` calls
 * `getAttribute("data-status=complete")`, which is null for every element alive, so the whole string
 * dropped out and the verdict rested on the locator alone.
 */
import { describe, it, expect } from 'vitest';
import { ElementQuerySchema } from './types.js';
import { PredicateSchema } from '@/verdict/predicate.js';

describe('ElementQuery.attrs', () => {
  it('refuses a `name=value` string rather than ignoring the value half', () => {
    const parsed = ElementQuerySchema.safeParse({
      testid: 'job',
      attrs: ['data-status=bogusvalue'],
    });
    expect(parsed.success).toBe(false);
    const message = parsed.success ? '' : JSON.stringify(parsed.error.issues);
    expect(message).toContain('data-status=bogusvalue');
    expect(message).toContain('attribute NAMES');
  });

  it('suggests a query.value element predicate that parses under PredicateSchema', () => {
    const parsed = ElementQuerySchema.safeParse({
      testid: 'job',
      attrs: ['value=x'],
    });
    expect(parsed.success).toBe(false);
    const message = parsed.success ? '' : (parsed.error.issues[0]?.message ?? '');
    expect(message).toContain('query.value');

    const exampleMatch = message.match(/`(\{[^`]+\})`/);
    const rawExample = exampleMatch?.[1];
    expect(rawExample).toBeDefined();
    if (rawExample === undefined) {
      return;
    }

    const suggested: unknown = JSON.parse(rawExample);
    const predicateResult = PredicateSchema.safeParse(suggested);
    expect(predicateResult.success).toBe(true);
    // A role alone matches every textbox on the page. The example must name the control.
    const name: unknown = (suggested as { query?: { name?: unknown } }).query?.name;
    expect(typeof name).toBe('string');
  });

  it('keeps a bare attribute name — the supported spelling — working', () => {
    expect(ElementQuerySchema.safeParse({ testid: 'job', attrs: ['data-status'] }).success).toBe(
      true,
    );
  });
});
