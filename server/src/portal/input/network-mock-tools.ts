import { z } from 'zod';
import { CDP_NO_PROVIDER_REASON, CDP_NO_PROVIDER_RECOMMENDATION } from '@reticlehq/core';
import { ReticleTool } from '@reticlehq/core';
import { sessionIdShape } from '@/surface/tools/tool-kit.js';
import { delayMsSchema, httpStatusSchema } from '@/surface/tools/args/numeric-bounds.js';
import { asString } from '@reticlehq/core';
import type { RealInputProvider } from './real-input.js';
import type { MockRule } from './network-mock.js';
import type { ToolDef, ToolDeps } from '@/surface/tools/tool-kit.js';

/** A provider that can install network mocks — narrows the optional capability so callers branch once. */
type MockCapable = RealInputProvider & {
  setMocks(sessionUrl: string, rules: MockRule[]): Promise<boolean>;
};

function mockProvider(deps: ToolDeps): MockCapable | undefined {
  const p = deps.realInput;
  return p !== undefined && 'function' === typeof p.setMocks ? (p as MockCapable) : undefined;
}

/**
 * Whether this call can mock the session: a lease of this caller, or a page the driven browser has.
 * Having a driven browser is not enough: it mocks its own page, whatever session was named.
 */
async function canMock(
  deps: ToolDeps,
  session: { readonly id: string; readonly url: string },
): Promise<boolean> {
  if (true === deps.pool?.heldBy(session.id, deps.attachId)) {
    return true;
  }
  const driven = mockProvider(deps);
  return driven !== undefined && driven.isAvailableFor(session.url);
}

/**
 * A header name is an HTTP token (RFC 9110), and a value has no line break.
 *
 * Chromium does not fulfill a response with any other header, and the request then waits for ever:
 * the app shows a spinner and no error says why. Measured on a real lease. Refused here by name.
 */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE = /^[^\r\n\0]*$/;
const headersShape = z.record(
  z.string().regex(HEADER_NAME, 'is not a valid header name'),
  z.string().regex(HEADER_VALUE, 'must not contain a line break'),
);

const ruleShape = z
  .object({
    urlContains: z
      .string()
      .min(1)
      .describe('Substring the request URL must contain, e.g. "/api/pay".'),
    method: z
      .string()
      .optional()
      .describe('Optional method filter (GET/POST/…), case-insensitive.'),
    status: httpStatusSchema.optional().describe('Fulfill with this HTTP status (default 200).'),
    body: z.string().optional().describe('Response body to fulfill with.'),
    contentType: z
      .string()
      .optional()
      .describe('Response content type (default application/json).'),
    headers: headersShape
      .optional()
      .describe(
        'Response headers, e.g. { "Retry-After": "30" }. `contentType` wins over a Content-Type here.',
      ),
    delayMs: delayMsSchema
      .optional()
      .describe('Delay (ms) before fulfilling — simulate a slow API.'),
    abort: z
      .boolean()
      .optional()
      .describe('Simulate a network failure (offline) instead of a response.'),
    forwardTo: z
      .string()
      .url()
      .optional()
      .describe(
        'Send the matching request on to this origin, e.g. "http://127.0.0.1:15500"; the path and query stay and the real server answers.',
      ),
  })
  .refine((r) => r.headers === undefined || r.forwardTo === undefined, {
    path: ['headers'],
    message: 'cannot be used with `forwardTo`, because the real server answers that request',
  });

/**
 * Narrow the validated tool args into MockRule[], omitting undefined keys (exactOptionalPropertyTypes).
 *
 * THROWS on a malformed rule rather than falling back to `[]`, because `[]` is not a neutral value
 * here — it is the documented way to clear every active mock. A rule with a wrong field name used to
 * produce exactly the call that turns mocking OFF, and the handler then reported `applied: true`
 * with `count: 0`. For a tool whose entire job is forcing an error state, that means the agent
 * checks the app's failure handling against the real backend, sees the happy path, and reports that
 * the error state works.
 *
 * Same rule as the action arguments: an argument that could not be understood is refused by name,
 * never reinterpreted into a destructive default. A valueless `fill` used to wipe the field and
 * report ok; it throws now, for this reason.
 *
 * `undefined` and `[]` still mean "clear" — those are deliberate, documented requests, not failures
 * to parse.
 */
export function toRules(value: unknown): MockRule[] {
  if (value === undefined) {
    return [];
  }
  const parsed = z.array(ruleShape).safeParse(value);
  if (!parsed.success) {
    const problem = parsed.error.issues
      .map((i) => `${0 === i.path.length ? 'mocks' : `mocks.${i.path.join('.')}`}: ${i.message}`)
      .join('; ');
    throw new Error(
      `reticle_network_mock could not read \`mocks\` (${problem}). Nothing was applied and mocking ` +
        'was left unchanged — an unreadable rule is NOT treated as a request to clear. A rule is ' +
        '{ urlContains, method?, status?, body?, contentType?, headers?, delayMs?, abort?, forwardTo? }; pass `clear: true` ' +
        'or an empty array if you meant to turn mocking off.',
    );
  }
  return parsed.data.map((r) => {
    const rule: MockRule = { urlContains: r.urlContains };
    if (r.method !== undefined) {
      rule.method = r.method;
    }
    if (r.status !== undefined) {
      rule.status = r.status;
    }
    if (r.body !== undefined) {
      rule.body = r.body;
    }
    if (r.contentType !== undefined) {
      rule.contentType = r.contentType;
    }
    if (r.headers !== undefined) {
      rule.headers = r.headers;
    }
    if (r.delayMs !== undefined) {
      rule.delayMs = r.delayMs;
    }
    if (r.abort !== undefined) {
      rule.abort = r.abort;
    }
    if (r.forwardTo !== undefined) {
      rule.forwardTo = r.forwardTo;
    }
    return rule;
  });
}

/**
 * The applied result, after telling the recorder. Steps driven while a mock is active are marked
 * on the ambient tape, so a journey proved against mocked responses is not auto-saved as a flow
 * that would replay against the real backend (#1459).
 */
function mocksApplied(
  deps: ToolDeps,
  sessionId: string,
  count: number,
): { applied: true; count: number } {
  deps.recordings.markMocked(sessionId, 0 < count);
  return { applied: true, count };
}

export const NETWORK_MOCK_TOOLS: ToolDef[] = [
  {
    name: ReticleTool.NETWORK_MOCK,
    description:
      'Stub or intercept network requests on a driven page (`reticle drive` / RETICLE_CDP_URL) or a ' +
      'leased Playwright tab (`reticle_lease acquire`): return a 500, force offline (abort), delay ' +
      'a response, or set its headers — so you can deterministically test error and edge states without touching the ' +
      'backend ("verify the app handles a failed payment"). Pass `mocks` (first matching rule wins); ' +
      'pass an empty array or `clear: true` to turn mocking off.',
    inputSchema: {
      // The rule fields each carry their own `.describe()` on `ruleShape`, but the params
      // view reads only the top-level description of each entry, so those are flattened
      // away before an agent sees them. Naming the shape here is what keeps the tool
      // callable from its own description instead of by guessing and failing first.
      mocks: z
        .array(ruleShape)
        .optional()
        .describe(
          'Interception rules, first match wins: { urlContains, method?, status?, body?, contentType?, headers?, delayMs?, abort?, forwardTo? }. Omit or pass [] to clear.',
        ),
      clear: z.boolean().optional().describe('Clear all active mocks (same as mocks: []).'),
      ...sessionIdShape,
    },
    outputSchema: {
      applied: z.boolean(),
      count: z.number(),
      ok: z.boolean().optional(),
      reason: z.string().optional(),
      recommendation: z.string().optional(),
    },
    handler: async (deps, args) => {
      const session = await deps.sessions.resolveServing(asString(args['sessionId']), (s) =>
        canMock(deps, s),
      );
      const rules = true === args['clear'] ? [] : toRules(args['mocks']);
      // A lease is mocked as the lease, and the driven browser mocks only a page it has. The driven
      // provider mocks its own page whatever session was named: taken first, it mocked another tab,
      // answered `applied: true`, and the lease's real write reached the backend.
      const driven = mockProvider(deps);
      const provider =
        driven !== undefined &&
        deps.pool?.leaseUrl(session.id) === undefined &&
        (await driven.isAvailableFor(session.url))
          ? driven
          : undefined;
      if (provider !== undefined) {
        const applied = await provider.setMocks(session.url, rules);
        if (applied) {
          return mocksApplied(deps, session.id, rules.length);
        }
      }
      // A lease is a Playwright-owned page — CDP intercept was always there, this tool just had no
      // route to it. Tried after the driven provider: when both exist, drive is the page the caller
      // means, and a lease is the fallback rather than a competitor.
      const leased = await deps.pool?.setMocksLease(session.id, rules);
      if (true === leased) {
        return mocksApplied(deps, session.id, rules.length);
      }
      return {
        applied: false,
        count: 0,
        ok: false,
        reason: CDP_NO_PROVIDER_REASON,
        recommendation: CDP_NO_PROVIDER_RECOMMENDATION,
      };
    },
  },
];
