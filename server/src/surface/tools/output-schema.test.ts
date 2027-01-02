/**
 * An outputSchema that describes nothing the tool returns.
 *
 * `reticle_clock` declared `{ ok?, elapsed? }`. The browser command returns `{ frozen }`. Neither
 * declared field exists, and MCP strips undeclared fields from `structuredContent` — so a successful
 * freeze and a failed one both validated to `{}`, and a caller reading structuredContent could not
 * tell them apart. Reported from a field sweep under the `full` profile, where output schemas are sent.
 *
 * The general rule this pins: a declared output field must be one the tool can actually produce. A
 * schema whose keys never appear is worse than no schema, because it silently erases the answer.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TOOLS, MERGED_TOOLS } from './tools.js';
import { ReticleTool } from '@reticlehq/core';

const schemaOf = (name: string): Record<string, unknown> | undefined =>
  TOOLS.find((t) => t.name === name)?.outputSchema;

const descriptionOf = (schema: unknown): string => {
  if ('object' !== typeof schema || null === schema || !('description' in schema)) {
    return '';
  }
  const value = (schema as { description?: unknown }).description;
  return 'string' === typeof value ? value : '';
};

describe('reticle_clock output', () => {
  it('declares the field it actually returns', () => {
    const schema = schemaOf(ReticleTool.CLOCK);
    expect(schema).toBeDefined();
    expect(Object.keys(schema ?? {})).toContain('frozen');
  });

  it('no longer declares fields the command never produces', () => {
    // `ok` and `elapsed` come from no clock code path; declaring them stripped the real answer.
    expect(Object.keys(schemaOf(ReticleTool.CLOCK) ?? {})).not.toContain('elapsed');
  });
});

/**
 * A hint field the browser emits and the schema does not declare is silently dropped.
 *
 * This exact loss has happened twice on this one object. `presentRegions` was emitted by the browser
 * and undeclared here, so the successor field was invisible on every zero-match result while its
 * deprecated predecessor was the only thing an agent could see; the second version of the fix then
 * omitted `sample` and repeated the sin one level down.
 *
 * `nameNearMiss` is the third field on the same object, added because a role+name query is exact and
 * a miss used to say nothing about the label the caller was one word away from. It is pinned here
 * rather than trusted, because the failure is silent by construction: nothing throws, no test
 * reddens, and the data is simply not there.
 */
describe('the zero-match hint declares everything the browser puts in it', () => {
  /** The declared keys of the `hint` object, through zod's optional() wrapper. */
  const hintShape = (): string[] => {
    const hint = schemaOf(ReticleTool.QUERY)?.['hint'];
    const parsed = z.object({ hint: hint as z.ZodTypeAny }).safeParse({
      hint: {
        route: '/x',
        presentRegions: [],
        presentTestids: [],
        knownEmptyState: false,
        splitText: { ref: 'e1' },
        nameNearMiss: ['2 Mesh'],
        nearest: [{ ref: 'e1', role: 'button', name: 'Save', nameTruncated: true }],
      },
    });
    expect(parsed.success).toBe(true);
    return Object.keys(parsed.success ? (parsed.data.hint as Record<string, unknown>) : {});
  };

  // Parsed, not introspected: zod STRIPS what it does not declare, so a field that survives a parse
  // is a field an agent will actually see. Reading the schema object would pass on a declaration
  // that is present but shaped wrong, which is the failure mode `sample` had.
  it.each(['route', 'presentRegions', 'knownEmptyState', 'splitText', 'nameNearMiss', 'nearest'])(
    'passes %s through instead of stripping it',
    (field) => {
      expect(hintShape()).toContain(field);
    },
  );
});

/**
 * A step with an `expect` records its own boolean verdict in `steps[].held`, why it missed or
 * could not be judged in `observed`, and the first index that did not hold (including an undecided
 * step) in `stopped_at`. None of these were named in the tool description or output schema (#1776),
 * so agents inferred success from `tail: null`.
 */
describe('reticle_act_sequence documents per-step verdict fields (#1776)', () => {
  const sequence = TOOLS.find((t) => t.name === ReticleTool.ACT_SEQUENCE);
  const mergedAct = MERGED_TOOLS.find((t) => t.name === ReticleTool.ACT);

  it('names steps[].held (boolean), observed and stopped_at in the tool description', () => {
    const desc = sequence?.description ?? '';
    expect(desc).toContain('steps[]');
    expect(desc).toContain('held');
    expect(desc).toContain('true | false');
    expect(desc).toContain('expect');
    expect(desc).toContain('observed');
    expect(desc).toContain('stopped_at');
    expect(desc).toContain('undecided');
  });

  it('documents held and observed on outputSchema.steps and undecided steps on stopped_at', () => {
    const schema = schemaOf(ReticleTool.ACT_SEQUENCE);
    const stepsDesc = descriptionOf(schema?.['steps']);
    const stoppedAtDesc = descriptionOf(schema?.['stopped_at']);

    expect(stepsDesc).toContain('expect');
    expect(stepsDesc).toContain('held');
    expect(stepsDesc).toContain('true | false');
    expect(stepsDesc).toContain('observed');
    expect(stepsDesc).toContain('window');
    expect(stepsDesc).toContain('digest');
    expect(stepsDesc).toContain('contradictions');

    expect(stoppedAtDesc).toContain('did not hold');
    expect(stoppedAtDesc).toContain('undecided');
    expect(stoppedAtDesc).toContain('0');
  });

  it('carries those field names into the merged reticle_act description', () => {
    const desc = mergedAct?.description ?? '';
    expect(desc).toContain('held');
    expect(desc).toContain('observed');
    expect(desc).toContain('stopped_at');
  });
});
