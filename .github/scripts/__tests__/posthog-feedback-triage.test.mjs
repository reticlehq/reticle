import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POSTHOG_HOST,
  MAX_ISSUES_PER_RUN,
  buildHogqlQuery,
  computeContentHash,
  extractDedupMarkers,
  formatFeedbackIssue,
  loadExistingDedupSets,
  normalizeFeedbackEvent,
  normalizePosthogHost,
  parseLookbackHours,
  queryPosthogFeedback,
  resolveIssueLabels,
  runPosthogFeedbackTriage,
  sanitizeProperties,
  sanitizeText,
  shouldIncludeEvent,
} from '../posthog-feedback-triage.mjs';

function makeMockGithub({ labels = [], issuesByLabel = {}, allIssues = [] } = {}) {
  const issues = {
    listLabelsForRepo: vi.fn().mockResolvedValue({
      data: labels.map((name) => ({ name })),
    }),
    listForRepo: vi.fn().mockImplementation(async (params) => {
      if (params.labels !== undefined) {
        return { data: issuesByLabel[params.labels] ?? [] };
      }
      return { data: allIssues };
    }),
    create: vi.fn().mockImplementation(async (params) => ({
      data: { number: 900 + issues.create.mock.calls.length, title: params.title },
    })),
  };
  const paginate = vi.fn(async (method, params) => {
    const res = await method(params);
    return Array.isArray(res) ? res : (res.data ?? []);
  });
  return { rest: { issues }, paginate };
}

describe('config and HogQL helpers', () => {
  it('normalizes PostHog host and warns on marketing domain', () => {
    expect(normalizePosthogHost('')).toEqual({ host: DEFAULT_POSTHOG_HOST, warning: null });
    expect(normalizePosthogHost('https://eu.posthog.com/')).toEqual({
      host: 'https://eu.posthog.com',
      warning: null,
    });
    const marketing = normalizePosthogHost('https://posthog.com/');
    expect(marketing.host).toBe('https://us.posthog.com');
    expect(marketing.warning).toContain('us.posthog.com');
  });

  it('validates and clamps lookbackHours safely', () => {
    expect(parseLookbackHours(undefined)).toBe(24);
    expect(parseLookbackHours('48')).toBe(48);
    expect(parseLookbackHours('not-a-number')).toBe(24);
    expect(parseLookbackHours('0')).toBe(24);
    expect(parseLookbackHours('9999')).toBe(720);
    expect(parseLookbackHours('24; DROP TABLE events')).toBe(24);
  });

  it('builds HogQL query with ClickHouse-safe internal filter and both event names', () => {
    const sql = buildHogqlQuery(24);
    expect(sql).toContain("event IN ('feedback_submitted', 'agent_feedback')");
    expect(sql).toContain("coalesce(toString(properties.internal), '') != 'true'");
    expect(sql).toContain('INTERVAL 24 HOUR');
  });
});

describe('queryPosthogFeedback', () => {
  it('skips cleanly when POSTHOG_API_KEY is missing or empty', async () => {
    const fetchSpy = vi.fn();
    const res = await queryPosthogFeedback({ apiKey: '', fetchImpl: fetchSpy });
    expect(res).toEqual({ skipped: true, reason: 'missing_api_key', rows: [], warning: null });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps HogQL columns and results into typed row objects', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          columns: ['properties', 'timestamp', 'uuid', 'event', 'distinct_id'],
          results: [
            [
              JSON.stringify({
                feedback_source: 'agent',
                feedback_kind: 'bug',
                feedback_text: 'Boom',
              }),
              '2026-11-28T10:00:00Z',
              'evt-1',
              'feedback_submitted',
              'anon-1',
            ],
          ],
        }),
    });

    const res = await queryPosthogFeedback({
      apiKey: 'phx_test_secret',
      projectId: '12345',
      host: 'https://us.posthog.com',
      lookbackHours: 12,
      fetchImpl,
    });

    expect(res.skipped).toBe(false);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toEqual({
      uuid: 'evt-1',
      event: 'feedback_submitted',
      timestamp: '2026-11-28T10:00:00Z',
      distinctId: 'anon-1',
      properties: { feedback_source: 'agent', feedback_kind: 'bug', feedback_text: 'Boom' },
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://us.posthog.com/api/projects/12345/query/');
    expect(init.headers.Authorization).toBe('Bearer phx_test_secret');
  });

  it('never leaks apiKey in error messages when PostHog rejects the query', async () => {
    const secret = 'phx_super_secret_token_value';
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => `Unauthorized for ${secret}`,
    });

    await expect(
      queryPosthogFeedback({ apiKey: secret, projectId: '1', fetchImpl }),
    ).rejects.toThrow(/401/);

    try {
      await queryPosthogFeedback({ apiKey: secret, projectId: '1', fetchImpl });
    } catch (err) {
      expect(err.message).not.toContain(secret);
    }
  });
});

describe('shouldIncludeEvent', () => {
  it('filters out internal events regardless of boolean or string representation', () => {
    expect(
      shouldIncludeEvent({
        eventName: 'feedback_submitted',
        properties: { internal: true, feedback_source: 'agent' },
      }),
    ).toBe(false);
    expect(
      shouldIncludeEvent({
        eventName: 'feedback_submitted',
        properties: { internal: 'true', feedback_source: 'agent' },
      }),
    ).toBe(false);
  });

  it('keeps agent_feedback events even when feedback_source is omitted, and filters human feedback_submitted', () => {
    expect(
      shouldIncludeEvent({ eventName: 'agent_feedback', properties: { text: 'No source set' } }),
    ).toBe(true);
    expect(
      shouldIncludeEvent({
        eventName: 'feedback_submitted',
        properties: { feedback_source: 'agent', feedback_text: 'Agent bug' },
      }),
    ).toBe(true);
    expect(
      shouldIncludeEvent({
        eventName: 'feedback_submitted',
        properties: { feedback_source: 'human', feedback_text: 'CLI human note' },
      }),
    ).toBe(false);
  });
});

describe('PII and secret sanitization', () => {
  it('redacts tokens, bearer headers, emails, and non-local IPs', () => {
    const dirty = [
      'Authorization: Bearer my-secret-jwt-123',
      'keys phx_abcdef1234567890 phc_abcdef1234567890 ghp_1234567890abcdefghij sk-1234567890abcdefghij',
      'contact me at alice@example.com from 203.0.113.42 (local 127.0.0.1 ok)',
    ].join('\n');
    const clean = sanitizeText(dirty);
    expect(clean).not.toContain('my-secret-jwt-123');
    expect(clean).not.toContain('phx_abcdef1234567890');
    expect(clean).not.toContain('phc_abcdef1234567890');
    expect(clean).not.toContain('ghp_1234567890abcdefghij');
    expect(clean).not.toContain('sk-1234567890abcdefghij');
    expect(clean).not.toContain('alice@example.com');
    expect(clean).not.toContain('203.0.113.42');
    expect(clean).toContain('127.0.0.1');
  });

  it('strips feedback_contact, contact, $ip, and $geoip_* from sanitized properties', () => {
    const clean = sanitizeProperties({
      feedback_kind: 'bug',
      feedback_text: 'Saw error with email bob@acme.io',
      feedback_contact: 'bob@acme.io',
      contact: 'bob@acme.io',
      $ip: '203.0.113.5',
      $geoip_city_name: 'Bengaluru',
      nested: { token: 'ghp_1234567890123456789012345', ok: 'value' },
    });

    expect(clean).not.toHaveProperty('feedback_contact');
    expect(clean).not.toHaveProperty('contact');
    expect(clean).not.toHaveProperty('$ip');
    expect(clean).not.toHaveProperty('$geoip_city_name');
    expect(clean.feedback_text).not.toContain('bob@acme.io');
    expect(clean.nested.token).toBe('[redacted]');
    expect(clean.nested.ok).toBe('value');
  });
});

describe('normalizeFeedbackEvent and formatFeedbackIssue', () => {
  it('parses Reticle native feedback_* fields, sanitizes trace, and strips feedback_contact', () => {
    const normalized = normalizeFeedbackEvent({
      uuid: 'uuid-123',
      event: 'feedback_submitted',
      timestamp: '2026-11-28T12:00:00Z',
      distinctId: 'anon-9',
      properties: {
        feedback_source: 'agent',
        feedback_kind: 'gap',
        feedback_text: 'Could not observe toast from alice@example.com',
        feedback_trace: 'reticle_act ok -> token=secret123 -> reticle_assert unknown',
        feedback_stack: 'next',
        feedback_stackMajor: 15,
        feedback_runtime: 'web',
        feedback_client: 'claude-code',
        feedback_clientVersion: '1.2.3',
        feedback_model: 'sonnet',
        feedback_need: 'Observe portal toast',
        feedback_impact: 'Avoids false unknown',
        feedback_currentApproach: 'Polled manually',
        feedback_contact: 'private-reply@example.com',
        version: '3.11.1',
        os: 'win32',
      },
    });

    expect(normalized.kind).toBe('gap');
    expect(normalized.text).not.toContain('alice@example.com');
    expect(normalized.trace).not.toContain('secret123');
    expect(normalized.framework).toBe('next');

    const sanitizedProps = sanitizeProperties({
      feedback_kind: 'gap',
      feedback_contact: 'private-reply@example.com',
      $geoip_country_code: 'IN',
    });
    const contentHash = computeContentHash(normalized);
    const issue = formatFeedbackIssue(normalized, {
      uuid: 'uuid-123',
      timestamp: '2026-11-28T12:00:00Z',
      contentHash,
      sanitizedProperties: sanitizedProps,
    });

    expect(issue.title).toBe('[agent-feedback] gap: Could not observe toast from [redacted]');
    expect(issue.body).toContain('## Summary');
    expect(issue.body).toContain('## Context & Impact');
    expect(issue.body).toContain('## Agent & Environment Metadata');
    expect(issue.body).toContain('## Agent Trace');
    expect(issue.body).toContain('<details>');
    expect(issue.body).not.toContain('private-reply@example.com');
    expect(issue.body).not.toContain('feedback_contact');
    expect(issue.body).toContain('<!-- posthog-event-id: uuid-123 -->');
    expect(issue.body).toContain(`<!-- posthog-content-hash: ${contentHash} -->`);
  });

  it('truncates long issue titles at 72 summary characters', () => {
    const longText = 'A'.repeat(120);
    const normalized = normalizeFeedbackEvent({
      uuid: 'u1',
      event: 'agent_feedback',
      timestamp: '2026-11-28T00:00:00Z',
      properties: { kind: 'bug', text: longText },
    });
    const issue = formatFeedbackIssue(normalized, {
      uuid: 'u1',
      timestamp: '2026-11-28T00:00:00Z',
      contentHash: computeContentHash(normalized),
      sanitizedProperties: {},
    });
    expect(issue.title.length).toBeLessThanOrEqual('[agent-feedback] bug: '.length + 72);
    expect(issue.title.endsWith('...')).toBe(true);
  });
});

describe('deduplication and fork-safe fallback', () => {
  it('extracts posthog-event-id and posthog-content-hash markers', () => {
    const body = [
      'Some body',
      '<!-- posthog-event-id: evt-abc-123 -->',
      '<!-- posthog-content-hash: deadbeef12345678 -->',
    ].join('\n');
    expect(extractDedupMarkers(body)).toEqual({
      eventId: 'evt-abc-123',
      contentHash: 'deadbeef12345678',
    });
  });

  it('loads markers from agent-reported/agent-feedback labels when present', async () => {
    const github = makeMockGithub({
      labels: ['agent-reported', 'bug'],
      issuesByLabel: {
        'agent-reported': [
          {
            number: 10,
            body: '<!-- posthog-event-id: evt-1 -->\n<!-- posthog-content-hash: hash-1 -->',
          },
        ],
      },
    });
    const { eventIds, contentHashes } = await loadExistingDedupSets({
      github,
      owner: 'reticlehq',
      repo: 'reticle',
      existingLabels: new Set(['agent-reported', 'bug']),
    });
    expect(eventIds.has('evt-1')).toBe(true);
    expect(contentHashes.has('hash-1')).toBe(true);
  });

  it('falls back to scanning recent state:all issues on a fork with no agent-* labels', async () => {
    const github = makeMockGithub({
      labels: ['bug'],
      allIssues: [
        { number: 5, body: '<!-- posthog-event-id: fork-evt-1 -->', pull_request: undefined },
        { number: 6, body: '<!-- posthog-event-id: pr-should-ignore -->', pull_request: {} },
      ],
    });
    const { eventIds } = await loadExistingDedupSets({
      github,
      owner: 'forkuser',
      repo: 'reticle',
      existingLabels: new Set(['bug']),
    });
    expect(eventIds.has('fork-evt-1')).toBe(true);
    expect(eventIds.has('pr-should-ignore')).toBe(false);
  });
});

describe('resolveIssueLabels', () => {
  it('intersects desired labels with existing repo labels so missing labels never cause 422', () => {
    const existing = new Set([
      'agent-reported',
      'bug',
      'enhancement',
      'fw/next',
      'platform/windows',
    ]);
    const labels = resolveIssueLabels(
      {
        kind: 'bug',
        text: 'Crash on Next.js',
        error: 'TypeError',
        framework: 'next',
        os: 'win32',
      },
      existing,
    );
    expect(labels.labels).toEqual(['agent-reported', 'bug', 'fw/next', 'platform/windows']);
    expect(labels.missingLabels).toContain('agent-feedback');
    expect(labels.missingLabels).toContain('needs-triage');
  });

  it('routes gaps and feature requests to enhancement', () => {
    const existing = new Set(['agent-reported', 'bug', 'enhancement']);
    const res = resolveIssueLabels(
      { kind: 'gap', text: 'Need shadow root inspection', os: 'linux' },
      existing,
    );
    expect(res.labels).toEqual(['agent-reported', 'enhancement']);
  });
});

describe('runPosthogFeedbackTriage end-to-end', () => {
  it('skips cleanly when POSTHOG_API_KEY is missing', async () => {
    const github = makeMockGithub();
    const result = await runPosthogFeedbackTriage({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      apiKey: '',
    });
    expect(result.skipped).toBe(true);
    expect(result.created).toEqual([]);
    expect(github.rest.issues.create).not.toHaveBeenCalled();
  });

  it('deduplicates by UUID and contentHash, respects dryRun, and enforces MAX_ISSUES_PER_RUN', async () => {
    const github = makeMockGithub({
      labels: ['agent-reported', 'bug', 'enhancement'],
      issuesByLabel: {
        'agent-reported': [
          {
            number: 50,
            body: '<!-- posthog-event-id: already-seen-uuid -->\n<!-- posthog-content-hash: 0000 -->',
          },
        ],
      },
    });

    const rows = [
      // Should skip: matching UUID
      [
        'already-seen-uuid',
        'feedback_submitted',
        '2026-11-28T01:00:00Z',
        'a1',
        JSON.stringify({
          feedback_source: 'agent',
          feedback_kind: 'bug',
          feedback_text: 'Existing',
        }),
      ],
      // Should create
      [
        'new-uuid-1',
        'feedback_submitted',
        '2026-11-28T02:00:00Z',
        'a2',
        JSON.stringify({
          feedback_source: 'agent',
          feedback_kind: 'bug',
          feedback_text: 'Same crash!',
        }),
      ],
      // Should skip: same content hash as new-uuid-1 within same batch
      [
        'new-uuid-2',
        'feedback_submitted',
        '2026-11-28T03:00:00Z',
        'a3',
        JSON.stringify({
          feedback_source: 'agent',
          feedback_kind: 'bug',
          feedback_text: '  same   crash! ',
        }),
      ],
    ];

    // Add 20 more unique events to verify MAX_ISSUES_PER_RUN circuit breaker
    for (let i = 0; i < 20; i += 1) {
      rows.push([
        `burst-${i}`,
        'agent_feedback',
        `2026-11-28T04:${String(i).padStart(2, '0')}:00Z`,
        'a4',
        JSON.stringify({ kind: 'gap', text: `Unique gap number ${i}` }),
      ]);
    }

    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          columns: ['uuid', 'event', 'timestamp', 'distinct_id', 'properties'],
          results: rows,
        }),
    });

    const dryResult = await runPosthogFeedbackTriage({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      apiKey: 'phx_test',
      projectId: '1',
      dryRun: true,
      fetchImpl,
    });
    expect(dryResult.created).toHaveLength(MAX_ISSUES_PER_RUN);
    expect(dryResult.cappedByCircuitBreaker).toBe(true);
    expect(github.rest.issues.create).not.toHaveBeenCalled();

    const liveResult = await runPosthogFeedbackTriage({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      apiKey: 'phx_test',
      projectId: '1',
      dryRun: false,
      fetchImpl,
    });
    expect(liveResult.created).toHaveLength(MAX_ISSUES_PER_RUN);
    expect(liveResult.skippedDuplicates).toBe(2);
    expect(github.rest.issues.create).toHaveBeenCalledTimes(MAX_ISSUES_PER_RUN);
  });

  it('sanitizes trace truncation, URL credentials, AWS/Slack/JWT keys, and preserves table formatting', () => {
    const dirty = [
      'https://user:secretpass@internal.example.com/hook',
      'AKIA1234567890ABCDEF',
      'xoxb-1234567890-abcdefghij',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345',
    ].join(' ');
    const cleaned = sanitizeText(dirty);
    expect(cleaned).not.toContain('secretpass');
    expect(cleaned).not.toContain('AKIA1234567890ABCDEF');
    expect(cleaned).not.toContain('xoxb-1234567890-abcdefghij');
    expect(cleaned).not.toContain('signature12345');

    const longTrace = `${'reticle_look ok '.repeat(600)}token=supersecret999`;
    const normalized = normalizeFeedbackEvent({
      uuid: 'u-trace',
      event: 'agent_feedback',
      timestamp: '2026-11-28T00:00:00Z',
      properties: {
        category: 'bug',
        message: 'Crash | pipe\nin title',
        tool_name: 'reticle_verify',
        error_message: 'Timeout after 5s',
        stack_framework: 'sveltekit',
        mcp_client: 'cursor',
        reticle_version: '3.11.1',
        trace: longTrace,
        feedback_contact: 'hidden@example.com',
      },
    });

    expect(normalized.kind).toBe('bug');
    expect(normalized.toolName).toBe('reticle_verify');
    expect(normalized.framework).toBe('sveltekit');
    expect(normalized.client).toBe('cursor');
    expect(normalized.trace.length).toBeLessThanOrEqual(8000);
    expect(normalized.trace).not.toContain('supersecret999');

    const issue = formatFeedbackIssue(normalized, {
      uuid: 'u-trace',
      timestamp: '2026-11-28T00:00:00Z',
      contentHash: computeContentHash(normalized),
      sanitizedProperties: { feedback_contact: 'hidden@example.com', ok: true },
    });
    expect(issue.title).toBe('[agent-feedback] bug: Crash | pipe in title');
    expect(issue.body).toContain('## Error / Failure Context');
    expect(issue.body).not.toContain('hidden@example.com');
  });

  it('escapes backslashes before pipes in metadata table cells', () => {
    const normalized = normalizeFeedbackEvent({
      uuid: 'u-escape',
      event: 'agent_feedback',
      timestamp: '2026-11-28T00:00:00Z',
      properties: {
        kind: 'bug',
        text: 'Table escape check',
        tool_name: 'a\\|b',
      },
    });
    const issue = formatFeedbackIssue(normalized, {
      uuid: 'u-escape',
      timestamp: '2026-11-28T00:00:00Z',
      contentHash: computeContentHash(normalized),
      sanitizedProperties: {},
    });
    expect(issue.body).toContain('| Tool | a\\\\\\|b |');
  });

  it('preserves canonical label casing and maps rating/docs/framework/platform labels', () => {
    const labelMap = new Map([
      ['agent-reported', 'agent-reported'],
      ['bug', 'Bug'],
      ['documentation', 'documentation'],
      ['good first issue', 'good first issue'],
      ['fw/vite', 'fw/vite'],
      ['platform/electron', 'platform/electron'],
      ['platform/macos', 'platform/macos'],
    ]);

    const bugByRating = resolveIssueLabels(
      {
        kind: 'experience',
        text: 'Slow startup',
        rating: 2,
        framework: 'vite',
        runtime: 'electron',
        os: 'darwin',
      },
      labelMap,
    );
    expect(bugByRating.labels).toEqual([
      'agent-reported',
      'Bug',
      'fw/vite',
      'platform/electron',
      'platform/macos',
    ]);

    const docsRes = resolveIssueLabels(
      { kind: 'docs', text: 'Typo in SKILL.md example' },
      labelMap,
    );
    expect(docsRes.labels).toContain('documentation');
    expect(docsRes.labels).toContain('good first issue');
  });

  it('handles PostHog non-JSON responses, numeric lookbackHours, and self-hosted URLs', async () => {
    expect(normalizePosthogHost('https://analytics.acme.dev///')).toEqual({
      host: 'https://analytics.acme.dev',
      warning: null,
    });
    expect(parseLookbackHours(1)).toBe(1);
    expect(parseLookbackHours(0)).toBe(24);
    expect(parseLookbackHours(900)).toBe(720);
    expect(parseLookbackHours(3.5)).toBe(24);

    const badJsonFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '<html>Redirected</html>',
    });
    await expect(
      queryPosthogFeedback({ apiKey: 'phx_1', fetchImpl: badJsonFetch }),
    ).rejects.toThrow(/non-JSON/);
  });

  it('scans up to 2 pages on fork fallback dedup and handles malformed JSON properties cell', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      number: i + 1,
      body: 5 === i ? '<!-- posthog-event-id: page1-hit -->' : 'unrelated',
    }));
    const page2 = [{ number: 101, body: '<!-- posthog-content-hash: page2-hash -->' }];
    const github = makeMockGithub({ labels: [] });
    github.rest.issues.listForRepo = vi
      .fn()
      .mockResolvedValueOnce({ data: page1 })
      .mockResolvedValueOnce({ data: page2 });

    const { eventIds, contentHashes, usedFallbackScan } = await loadExistingDedupSets({
      github,
      owner: 'forkuser',
      repo: 'reticle',
      existingLabels: new Set(),
    });
    expect(usedFallbackScan).toBe(true);
    expect(eventIds.has('page1-hit')).toBe(true);
    expect(contentHashes.has('page2-hash')).toBe(true);

    const malformed = normalizeFeedbackEvent({
      uuid: 'bad-json',
      event: 'agent_feedback',
      timestamp: '2026-11-28T00:00:00Z',
      properties: '{not-valid-json',
    });
    expect(malformed.kind).toBe('feedback');
    expect(malformed.text).toBe('');
  });
});
