/**
 * PostHog `feedback_submitted` / `agent_feedback` ingestion and GitHub issue triage.
 * Uses only Node built-in `fetch` and `node:crypto` with zero third-party dependencies.
 */
import { createHash } from 'node:crypto';

export const DEFAULT_POSTHOG_HOST = 'https://us.posthog.com';
export const DEFAULT_LOOKBACK_HOURS = 24;
export const MIN_LOOKBACK_HOURS = 1;
export const MAX_LOOKBACK_HOURS = 720;
export const MAX_ISSUES_PER_RUN = 15;
export const MAX_TITLE_SUMMARY_CHARS = 72;
export const MAX_TRACE_CHARS = 8000;
export const MAX_SCAN_ISSUES_FALLBACK = 200;

export const EVENT_ID_MARKER_PREFIX = 'posthog-event-id:';
export const CONTENT_HASH_MARKER_PREFIX = 'posthog-content-hash:';

const REDACTED = '[redacted]';
const POSTHOG_QUERY_NAME = 'reticle-agent-feedback-triage';
const QUERY_TIMEOUT_MS = 30_000;

const LOCAL_HOST = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0)$/;

const SENSITIVE_PROP_KEY =
  /^(?:feedback_contact|contact|\$ip|\$geoip_.*|.*(?:secret|token|password|passwd|pwd|api_?key|authorization).*)$/i;
const DROP_PROP_KEY = /^(?:feedback_contact|contact|\$ip|\$geoip_.*)$/i;

const SECRET_PATTERNS = [
  /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi,
  /\b(authorization|api[-_]?key|secret|token|password|passwd|pwd)\b(?:\s*[:=]\s*|\s+(?:(?:is|was|=|:)\s+)?)(?:(?:bearer|basic|token|digest)\s+)?\S+/gi,
  /\bBearer\s+[A-Za-z0-9._\-+/=]{8,}\b/gi,
  /\b(?:phx|phc)_[A-Za-z0-9_-]{8,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi,
];

const IP_V4_PATTERN = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;

const BUG_KEYWORDS = /\b(?:crash|crashed|broken|exception|500|failed|hang|hung|timeout|freeze)\b/i;
const ENHANCEMENT_KEYWORDS =
  /\b(?:support for|feature request|would be nice|add option|wish reticle)\b/i;
const DOCS_KEYWORDS = /\b(?:typo|readme|skill\.md|documentation|docs)\b/i;

const FRAMEWORK_LABEL_MAP = {
  astro: 'fw/astro',
  cra: 'fw/cra',
  html: 'fw/html',
  next: 'fw/next',
  nextjs: 'fw/next',
  nuxt: 'fw/nuxt',
  'react-router': 'fw/react-router',
  sveltekit: 'fw/sveltekit',
  vite: 'fw/vite',
};

const RUNTIME_OS_LABEL_MAP = {
  electron: 'platform/electron',
  tauri: 'platform/tauri',
  web: 'platform/web',
  win32: 'platform/windows',
  windows: 'platform/windows',
  darwin: 'platform/macos',
  macos: 'platform/macos',
  linux: 'platform/linux',
};

/** Normalize PostHog host URL and warn when pointed at the marketing domain. */
export function normalizePosthogHost(rawHost) {
  const trimmed = 'string' === typeof rawHost ? rawHost.trim().replace(/\/+$/, '') : '';
  if ('' === trimmed) {
    return { host: DEFAULT_POSTHOG_HOST, warning: null };
  }
  if ('https://posthog.com' === trimmed || 'http://posthog.com' === trimmed) {
    return {
      host: DEFAULT_POSTHOG_HOST,
      warning:
        'POSTHOG_HOST was set to posthog.com; normalized to https://us.posthog.com for the Query API.',
    };
  }
  return { host: trimmed, warning: null };
}

/** Parse and bound lookbackHours to a safe integer in [1, 720]. */
export function parseLookbackHours(raw) {
  if ('number' === typeof raw) {
    if (!Number.isInteger(raw) || raw < MIN_LOOKBACK_HOURS) {
      return DEFAULT_LOOKBACK_HOURS;
    }
    return Math.min(raw, MAX_LOOKBACK_HOURS);
  }
  if ('string' === typeof raw && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (parsed < MIN_LOOKBACK_HOURS) {
      return DEFAULT_LOOKBACK_HOURS;
    }
    return Math.min(parsed, MAX_LOOKBACK_HOURS);
  }
  return DEFAULT_LOOKBACK_HOURS;
}

/** Build the HogQL query selecting feedback_submitted and agent_feedback rows. */
export function buildHogqlQuery(lookbackHours) {
  const hours = parseLookbackHours(lookbackHours);
  return [
    'SELECT uuid, event, timestamp, distinct_id, properties',
    'FROM events',
    "WHERE event IN ('feedback_submitted', 'agent_feedback')",
    `  AND timestamp >= now() - INTERVAL ${hours} HOUR`,
    "  AND coalesce(toString(properties.internal), '') != 'true'",
    'ORDER BY timestamp ASC',
    'LIMIT 100',
  ].join('\n');
}

/** Redact secrets, tokens, emails, and non-local IPs from free text. */
export function sanitizeText(input) {
  if ('string' !== typeof input) {
    return '';
  }
  let text = input;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (_match, prefix) => {
      if ('string' === typeof prefix && '' !== prefix) {
        if (prefix.endsWith('://')) {
          return `${prefix}${REDACTED}@`;
        }
        return `${prefix}=${REDACTED}`;
      }
      return REDACTED;
    });
  }
  text = text.replace(IP_V4_PATTERN, (ip) => (LOCAL_HOST.test(ip) ? ip : REDACTED));
  return text;
}

/** Deep-sanitize PostHog properties and strip contact and GeoIP metadata. */
export function sanitizeProperties(rawProps, depth = 0) {
  if (depth > 6 || null === rawProps || 'object' !== typeof rawProps) {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(rawProps)) {
    if (DROP_PROP_KEY.test(key)) {
      continue;
    }
    if ('string' === typeof value) {
      out[key] = SENSITIVE_PROP_KEY.test(key) ? REDACTED : sanitizeText(value);
      continue;
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) => {
        if ('string' === typeof item) {
          return sanitizeText(item);
        }
        if (null !== item && 'object' === typeof item) {
          return sanitizeProperties(item, depth + 1);
        }
        return item;
      });
      continue;
    }
    if (null !== value && 'object' === typeof value) {
      out[key] = sanitizeProperties(value, depth + 1);
      continue;
    }
    out[key] = value;
  }
  return out;
}

function parsePropertiesCell(raw) {
  if (null !== raw && 'object' === typeof raw && !Array.isArray(raw)) {
    return raw;
  }
  if ('string' === typeof raw && '' !== raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (null !== parsed && 'object' === typeof parsed && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/** Query PostHog's HogQL endpoint; skips cleanly when apiKey is empty. */
export async function queryPosthogFeedback({
  apiKey,
  projectId = '@current',
  host = DEFAULT_POSTHOG_HOST,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  fetchImpl = fetch,
} = {}) {
  const token = 'string' === typeof apiKey ? apiKey.trim() : '';
  if ('' === token) {
    return { skipped: true, reason: 'missing_api_key', rows: [], warning: null };
  }

  const { host: baseHost, warning } = normalizePosthogHost(host);
  const resolvedProject =
    'string' === typeof projectId && '' !== projectId.trim() ? projectId.trim() : '@current';
  const url = `${baseHost}/api/projects/${encodeURIComponent(resolvedProject)}/query/`;
  const hogql = buildHogqlQuery(lookbackHours);

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: {
        kind: 'HogQLQuery',
        query: hogql,
      },
      name: POSTHOG_QUERY_NAME,
      refresh: 'blocking',
    }),
    signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
  });

  const rawBody = await response.text();
  if (!response.ok) {
    const safeSnippet = rawBody.split(token).join(REDACTED).slice(0, 300);
    throw new Error(`PostHog query failed with HTTP ${response.status}: ${safeSnippet}`);
  }

  let data;
  try {
    data = JSON.parse(rawBody);
  } catch {
    throw new Error(`PostHog query returned non-JSON response from ${baseHost}.`);
  }

  const columns = Array.isArray(data.columns) ? data.columns : [];
  const results = Array.isArray(data.results) ? data.results : [];
  const colIndex = new Map(columns.map((name, idx) => [String(name), idx]));

  const rows = results.map((row) => {
    const getCell = (col) => {
      const idx = colIndex.get(col);
      return undefined === idx ? undefined : row[idx];
    };
    return {
      uuid: String(getCell('uuid') ?? ''),
      event: String(getCell('event') ?? ''),
      timestamp: String(getCell('timestamp') ?? ''),
      distinctId: String(getCell('distinct_id') ?? ''),
      properties: parsePropertiesCell(getCell('properties')),
    };
  });

  return { skipped: false, reason: null, rows, warning };
}

/** Decide in JS whether a PostHog event should become an issue. */
export function shouldIncludeEvent({ eventName, properties, includeHuman = false }) {
  const props = null !== properties && 'object' === typeof properties ? properties : {};
  if (true === props.internal || 'true' === String(props.internal ?? '').toLowerCase()) {
    return false;
  }
  if (true === includeHuman) {
    return true;
  }
  const source = String(props.feedback_source ?? props.source ?? '')
    .trim()
    .toLowerCase();
  if ('agent_feedback' === eventName) {
    return 'human' !== source;
  }
  if ('feedback_submitted' === eventName) {
    return 'agent' === source;
  }
  return 'agent' === source;
}

function firstString(props, keys) {
  for (const key of keys) {
    const val = props[key];
    if ('string' === typeof val && '' !== val.trim()) {
      return val.trim();
    }
  }
  return '';
}

function firstNumber(props, keys) {
  for (const key of keys) {
    const val = props[key];
    if ('number' === typeof val && Number.isFinite(val)) {
      return val;
    }
    if ('string' === typeof val && /^\d+(?:\.\d+)?$/.test(val.trim())) {
      return Number(val.trim());
    }
  }
  return undefined;
}

/** Normalize PostHog feedback properties using Reticle's native schema plus fallbacks. */
export function normalizeFeedbackEvent(row) {
  const props = parsePropertiesCell(row?.properties);
  const rawText = firstString(props, [
    'feedback_text',
    'text',
    'feedback',
    'message',
    'description',
    'comment',
  ]);
  const rawTrace = firstString(props, ['feedback_trace', 'trace']);
  const rawKind = firstString(props, ['feedback_kind', 'kind', 'category', 'type']).toLowerCase();
  const rawTool = firstString(props, ['tool_name', 'tool', 'command', 'mcp_tool']);
  const rawError = firstString(props, ['error', 'error_message', 'failure_reason', 'stack']);
  const rawNeed = firstString(props, ['feedback_need', 'need']);
  const rawImpact = firstString(props, ['feedback_impact', 'impact']);
  const rawCurrentApproach = firstString(props, ['feedback_currentApproach', 'currentApproach']);

  return {
    uuid: String(row?.uuid ?? ''),
    event: String(row?.event ?? ''),
    timestamp: String(row?.timestamp ?? ''),
    source: firstString(props, ['feedback_source', 'source']) || 'agent',
    kind: rawKind || 'feedback',
    text: sanitizeText(rawText),
    trace: sanitizeText(rawTrace.slice(0, MAX_TRACE_CHARS)),
    toolName: sanitizeText(rawTool),
    error: sanitizeText(rawError),
    rating: firstNumber(props, ['feedback_rating', 'rating', 'score', 'sentiment']),
    need: sanitizeText(rawNeed),
    impact: sanitizeText(rawImpact),
    currentApproach: sanitizeText(rawCurrentApproach),
    framework: firstString(props, [
      'feedback_stack',
      'framework',
      'stack_framework',
      'adapter',
      'stack',
    ]),
    frameworkMajor: firstNumber(props, ['feedback_stackMajor']),
    runtime: firstString(props, ['feedback_runtime', 'runtime']),
    engine: firstString(props, ['feedback_engine', 'engine']),
    driver: firstString(props, ['feedback_driver', 'driver']),
    mcpScope: firstString(props, ['feedback_mcpScope', 'mcpScope']),
    client: firstString(props, ['feedback_client', 'client', 'agent', 'agent_name', 'mcp_client']),
    clientVersion: firstString(props, ['feedback_clientVersion', 'clientVersion']),
    model: sanitizeText(firstString(props, ['feedback_model', 'model'])),
    version: firstString(props, ['version', 'reticle_version', '$lib_version']),
    os: firstString(props, ['os']),
  };
}

/** Compute a deterministic 16-char SHA-256 content fingerprint for deduplication. */
export function computeContentHash(normalized) {
  const parts = [normalized?.kind, normalized?.toolName, normalized?.text, normalized?.error].map(
    (part) =>
      String(part ?? '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' '),
  );
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}

/** Extract posthog-event-id and posthog-content-hash markers from an issue body. */
export function extractDedupMarkers(issueBody) {
  if ('string' !== typeof issueBody) {
    return { eventId: null, contentHash: null };
  }
  const eventMatch = issueBody.match(/<!--\s*posthog-event-id:\s*([^\s>]+)\s*-->/);
  const hashMatch = issueBody.match(/<!--\s*posthog-content-hash:\s*([^\s>]+)\s*-->/);
  return {
    eventId: null !== eventMatch ? eventMatch[1] : null,
    contentHash: null !== hashMatch ? hashMatch[1] : null,
  };
}

function recordIssueMarkers(issues, eventIds, contentHashes) {
  for (const item of issues) {
    if (item?.pull_request) {
      continue;
    }
    const markers = extractDedupMarkers(item?.body);
    if (null !== markers.eventId) {
      eventIds.add(markers.eventId);
    }
    if (null !== markers.contentHash) {
      contentHashes.add(markers.contentHash);
    }
  }
}

/** Load existing dedup markers, falling back to recent issues when agent labels do not exist. */
export async function loadExistingDedupSets({ github, owner, repo, existingLabels }) {
  const eventIds = new Set();
  const contentHashes = new Set();
  const labelCandidates = ['agent-reported', 'agent-feedback'].filter((name) =>
    existingLabels.has(name),
  );

  if (0 < labelCandidates.length) {
    for (const label of labelCandidates) {
      const issues = await github.paginate(github.rest.issues.listForRepo, {
        owner,
        repo,
        labels: label,
        state: 'all',
        per_page: 100,
      });
      recordIssueMarkers(issues, eventIds, contentHashes);
    }
    return { eventIds, contentHashes, usedFallbackScan: false };
  }

  const collected = [];
  for (let page = 1; page <= 2; page += 1) {
    const res = await github.rest.issues.listForRepo({
      owner,
      repo,
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: 100,
      page,
    });
    const batch = Array.isArray(res) ? res : (res?.data ?? []);
    collected.push(...batch);
    if (batch.length < 100 || collected.length >= MAX_SCAN_ISSUES_FALLBACK) {
      break;
    }
  }
  recordIssueMarkers(collected.slice(0, MAX_SCAN_ISSUES_FALLBACK), eventIds, contentHashes);
  return { eventIds, contentHashes, usedFallbackScan: true };
}

/** Route normalized feedback to desired labels and intersect with existing repo labels. */
export function resolveIssueLabels(normalized, existingLabelMap) {
  const desired = ['agent-reported', 'agent-feedback', 'needs-triage'];
  const kind = String(normalized?.kind ?? '').toLowerCase();
  const textAndError = `${normalized?.text ?? ''} ${normalized?.error ?? ''}`;
  const hasBugRating = undefined !== normalized?.rating && normalized.rating <= 2;

  if (
    'bug' === kind ||
    '' !== (normalized?.error ?? '') ||
    hasBugRating ||
    BUG_KEYWORDS.test(textAndError)
  ) {
    desired.push('bug');
  } else if (
    ['gap', 'feature', 'feature_request', 'enhancement', 'improvement', 'idea'].includes(kind) ||
    ENHANCEMENT_KEYWORDS.test(textAndError)
  ) {
    desired.push('enhancement');
  }

  if ('docs' === kind || DOCS_KEYWORDS.test(textAndError)) {
    desired.push('documentation', 'good first issue');
  }

  const fwKey = String(normalized?.framework ?? '').toLowerCase();
  if ('' !== fwKey && undefined !== FRAMEWORK_LABEL_MAP[fwKey]) {
    desired.push(FRAMEWORK_LABEL_MAP[fwKey]);
  }

  for (const field of [normalized?.runtime, normalized?.os]) {
    const key = String(field ?? '').toLowerCase();
    if ('' !== key && undefined !== RUNTIME_OS_LABEL_MAP[key]) {
      desired.push(RUNTIME_OS_LABEL_MAP[key]);
    }
  }

  const isMap = existingLabelMap instanceof Map;
  const labels = [];
  const missingLabels = [];
  const seen = new Set();

  for (const candidate of desired) {
    const lower = candidate.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    if (isMap) {
      const canonical = existingLabelMap.get(lower);
      if (undefined !== canonical) {
        labels.push(canonical);
      } else {
        missingLabels.push(candidate);
      }
    } else if (existingLabelMap.has(lower)) {
      labels.push(candidate);
    } else {
      missingLabels.push(candidate);
    }
  }

  return { labels, missingLabels };
}

function truncateSummary(text, maxChars = MAX_TITLE_SUMMARY_CHARS) {
  const singleLine = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if ('' === singleLine) {
    return 'Agent feedback report';
  }
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxChars - 3).trimEnd()}...`;
}

function escapeTableCell(value) {
  return String(value ?? '—')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

/** Render the GitHub issue title and Markdown body with hidden dedup markers. */
export function formatFeedbackIssue(
  normalized,
  { uuid, timestamp, contentHash, sanitizedProperties },
) {
  const kind = normalized.kind || 'feedback';
  const title = `[agent-feedback] ${kind}: ${truncateSummary(normalized.text)}`;

  const frameworkValue =
    '' !== normalized.framework && undefined !== normalized.frameworkMajor
      ? `${normalized.framework} (${normalized.frameworkMajor})`
      : normalized.framework;
  const clientValue =
    '' !== normalized.client && '' !== normalized.clientVersion
      ? `${normalized.client} ${normalized.clientVersion}`
      : normalized.client;

  const metadataRows = [
    ['Source', normalized.source],
    ['Kind', kind],
    ['Tool', normalized.toolName],
    ['Agent / Client', clientValue],
    ['Model', normalized.model],
    ['Framework', frameworkValue],
    ['Runtime / OS', [normalized.runtime, normalized.os].filter(Boolean).join(' / ')],
    ['Engine / Driver', [normalized.engine, normalized.driver].filter(Boolean).join(' / ')],
    ['Reticle Version', normalized.version],
    ['Rating', undefined !== normalized.rating ? String(normalized.rating) : ''],
    ['Event Timestamp', timestamp],
  ].filter(([, val]) => '' !== val && undefined !== val);

  const sections = ['## Summary', '', normalized.text || '_No summary text provided._'];

  if ('' !== normalized.need || '' !== normalized.impact || '' !== normalized.currentApproach) {
    sections.push('', '## Context & Impact', '');
    if ('' !== normalized.need) {
      sections.push(`- **Need:** ${normalized.need}`);
    }
    if ('' !== normalized.impact) {
      sections.push(`- **Impact:** ${normalized.impact}`);
    }
    if ('' !== normalized.currentApproach) {
      sections.push(`- **Current Workaround:** ${normalized.currentApproach}`);
    }
  }

  sections.push(
    '',
    '## Agent & Environment Metadata',
    '',
    '| Field | Value |',
    '| --- | --- |',
    ...metadataRows.map(([k, v]) => `| ${k} | ${escapeTableCell(v)} |`),
  );

  if ('' !== normalized.error) {
    sections.push('', '## Error / Failure Context', '', '```text', normalized.error, '```');
  }

  if ('' !== normalized.trace) {
    sections.push(
      '',
      '## Agent Trace',
      '',
      '<details>',
      '<summary>Agent trace (sanitized)</summary>',
      '',
      '```text',
      normalized.trace,
      '```',
      '',
      '</details>',
    );
  }

  const sanitizedDump = sanitizeProperties(sanitizedProperties);
  sections.push(
    '',
    '## Raw Event Properties',
    '',
    '<details>',
    '<summary>Sanitized event properties</summary>',
    '',
    '```json',
    JSON.stringify(sanitizedDump, null, 2),
    '```',
    '',
    '</details>',
    '',
    `<!-- ${EVENT_ID_MARKER_PREFIX} ${uuid} -->`,
    `<!-- ${CONTENT_HASH_MARKER_PREFIX} ${contentHash} -->`,
  );

  return { title, body: sections.join('\n') };
}

/** Query PostHog, deduplicate, sanitize, and create GitHub issues. */
export async function runPosthogFeedbackTriage({
  github,
  context,
  apiKey,
  projectId = '@current',
  host = DEFAULT_POSTHOG_HOST,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  dryRun = false,
  includeHuman = false,
  fetchImpl = fetch,
}) {
  const queryRes = await queryPosthogFeedback({
    apiKey,
    projectId,
    host,
    lookbackHours,
    fetchImpl,
  });

  if (queryRes.skipped) {
    return {
      skipped: true,
      reason: queryRes.reason,
      warning: queryRes.warning,
      totalRows: 0,
      eligibleRows: 0,
      created: [],
      skippedDuplicates: 0,
      cappedByCircuitBreaker: false,
      missingLabels: [],
      dryRun,
    };
  }

  const { owner, repo } = context.repo;
  const repoLabels = await github.paginate(github.rest.issues.listLabelsForRepo, {
    owner,
    repo,
    per_page: 100,
  });
  const labelMap = new Map(
    repoLabels
      .filter((item) => 'string' === typeof item?.name)
      .map((item) => [item.name.toLowerCase(), item.name]),
  );

  const { eventIds, contentHashes, usedFallbackScan } = await loadExistingDedupSets({
    github,
    owner,
    repo,
    existingLabels: new Set(labelMap.keys()),
  });

  const eligibleRows = queryRes.rows.filter((row) =>
    shouldIncludeEvent({
      eventName: row.event,
      properties: row.properties,
      includeHuman,
    }),
  );

  const created = [];
  const missingLabelSet = new Set();
  let skippedDuplicates = 0;
  let cappedByCircuitBreaker = false;

  for (const row of eligibleRows) {
    if (created.length >= MAX_ISSUES_PER_RUN) {
      cappedByCircuitBreaker = true;
      break;
    }

    const normalized = normalizeFeedbackEvent(row);
    const contentHash = computeContentHash(normalized);

    if (('' !== row.uuid && eventIds.has(row.uuid)) || contentHashes.has(contentHash)) {
      skippedDuplicates += 1;
      continue;
    }

    const sanitizedProps = sanitizeProperties(row.properties);
    const { title, body } = formatFeedbackIssue(normalized, {
      uuid: row.uuid,
      timestamp: row.timestamp,
      contentHash,
      sanitizedProperties: sanitizedProps,
    });
    const { labels, missingLabels } = resolveIssueLabels(normalized, labelMap);
    for (const missing of missingLabels) {
      missingLabelSet.add(missing);
    }

    if ('' !== row.uuid) {
      eventIds.add(row.uuid);
    }
    contentHashes.add(contentHash);

    if (dryRun) {
      created.push({ number: null, title, labels, uuid: row.uuid, contentHash, body });
      continue;
    }

    const res = await github.rest.issues.create({
      owner,
      repo,
      title,
      body,
      labels,
    });
    created.push({
      number: res?.data?.number ?? null,
      title,
      labels,
      uuid: row.uuid,
      contentHash,
    });
  }

  return {
    skipped: false,
    reason: null,
    warning: queryRes.warning,
    usedFallbackScan,
    totalRows: queryRes.rows.length,
    eligibleRows: eligibleRows.length,
    created,
    skippedDuplicates,
    cappedByCircuitBreaker,
    missingLabels: [...missingLabelSet],
    dryRun,
  };
}
