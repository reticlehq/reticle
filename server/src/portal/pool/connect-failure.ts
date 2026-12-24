/**
 * Detects when an app's generated Reticle connect module fails to load or throws during import
 * (#1241).
 *
 * When a connect module (`/@reticle-connect`, `src/reticle-dev.ts`, or a framework equivalent)
 * fails a dev-server transform, returns HTTP 404/500, or throws at module evaluation time, the
 * app's SDK never starts. The lease pool already listens to the page before `goto`, so recording
 * the failure per lease lets `reticle_lease` name the failed module URL instead of falling through
 * to a silent fallback or a generic `sdk_never_dialled`.
 */
import { redactUrl } from '@reticlehq/core';
import type { PooledPage, PooledPageError } from './pool-contract.js';

/** A recorded load or evaluation failure for an app's Reticle connect module. */
export interface ConnectModuleFailure {
  /** The redacted URL of the connect module that failed to load or threw. */
  url: string;
  /** The first line of the console or exception message, with URLs redacted. */
  detail: string;
  /** Present when the message had more lines, which `detail` does not keep. */
  detailTruncated?: true;
}

/**
 * Matches the last path segment of the connect modules Reticle injects or generates:
 * - `/@reticle-connect` (Vite virtual module, with or without a base prefix)
 * - `reticle-dev.{ts,js,tsx,jsx,mts,mjs,cts,cjs}` (Vite, Next, SvelteKit, Electron)
 * - `reticle-connect.{ts,js,tsx,jsx,mts,mjs,cts,cjs}` (Next/React component or static script)
 * - `reticle.client.{ts,js,mts,mjs}` (Nuxt client plugin)
 */
const CONNECT_MODULE_BASENAME =
  /^(?:@reticle-connect|reticle-(?:dev|connect)|reticle\.client)(?:\.[cm]?[jt]sx?)?$/i;

const CONSOLE_LOAD_FAILURE_MARKERS: readonly string[] = [
  'failed to load resource',
  'failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'failed to resolve module specifier',
];

const HTTP_URL_PATTERN = /https?:\/\/[^\s)'"<>]+/g;
const STACK_LINE_COL_SUFFIX = /:\d+(?::\d+)?$/;
const TRAILING_PUNCTUATION = /[.,;:]+$/;
const STACK_FRAME_LINE = /^\s*at\s/;

const failures = new Map<string, ConnectModuleFailure>();

function cleanCandidateUrl(raw: string): string {
  return raw.replace(TRAILING_PUNCTUATION, '').replace(STACK_LINE_COL_SUFFIX, '');
}

function firstLine(text: string): string {
  const newline = text.indexOf('\n');
  return (-1 === newline ? text : text.slice(0, newline)).trim();
}

/** The failure for the connect module at `matched`, with the first line of `message` as its detail. */
function failureOf(matched: string, message: string): ConnectModuleFailure {
  const line = firstLine(message);
  return {
    url: redactUrl(matched),
    detail: redactUrlsIn(line),
    ...(line === message.trim() ? {} : { detailTruncated: true }),
  };
}

function redactUrlsIn(text: string): string {
  return text.replace(HTTP_URL_PATTERN, (raw) => {
    const trimmed = raw.replace(TRAILING_PUNCTUATION, '');
    const trail = raw.slice(trimmed.length);
    const clean = trimmed.replace(STACK_LINE_COL_SUFFIX, '');
    const lineCol = trimmed.slice(clean.length);
    return `${redactUrl(clean)}${lineCol}${trail}`;
  });
}

function topStackFrame(stack: string): string | undefined {
  return stack.split('\n').find((line) => STACK_FRAME_LINE.test(line));
}

/** Whether `raw` is an http(s) URL pointing at a Reticle connect module. */
export function isConnectModuleUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!URL.canParse(trimmed)) {
    return false;
  }
  const parsed = new URL(trimmed);
  if ('http:' !== parsed.protocol && 'https:' !== parsed.protocol) {
    return false;
  }
  const slash = parsed.pathname.lastIndexOf('/');
  const basename = -1 === slash ? parsed.pathname : parsed.pathname.slice(slash + 1);
  return CONNECT_MODULE_BASENAME.test(basename);
}

function connectModuleUrlIn(text: string): string | undefined {
  for (const match of text.matchAll(HTTP_URL_PATTERN)) {
    const candidate = cleanCandidateUrl(match[0]);
    if (isConnectModuleUrl(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** Inspect a Chromium console message and optional source URL for a failed connect module load. */
export function connectFailureFromConsole(
  text: string,
  locationUrl?: string,
): ConnectModuleFailure | undefined {
  const line = firstLine(text);
  const lower = line.toLowerCase();
  if ('' === line || !CONSOLE_LOAD_FAILURE_MARKERS.some((marker) => lower.includes(marker))) {
    return undefined;
  }
  const matched =
    locationUrl !== undefined && isConnectModuleUrl(locationUrl)
      ? cleanCandidateUrl(locationUrl)
      : connectModuleUrlIn(line);
  return matched === undefined ? undefined : failureOf(matched, text);
}

/** Inspect a `pageerror` for a failed dynamic import of, or top-frame throw in, a connect module. */
export function connectFailureFromPageError(
  error: PooledPageError,
): ConnectModuleFailure | undefined {
  if ('' === firstLine(error.message)) {
    return undefined;
  }
  const topFrame = error.stack === undefined ? undefined : topStackFrame(error.stack);
  const matched =
    connectModuleUrlIn(error.message) ??
    (topFrame === undefined ? undefined : connectModuleUrlIn(topFrame));
  return matched === undefined ? undefined : failureOf(matched, error.message);
}

/** Record a connect module failure for `leaseId`, keeping the first one seen since navigation. */
export function recordConnectFailure(
  leaseId: string,
  failure: ConnectModuleFailure | undefined,
): void {
  if (failure !== undefined && !failures.has(leaseId)) {
    failures.set(leaseId, failure);
  }
}

/** Watch a leased page's console and new-document commits for connect module load failures. */
export function watchConnectConsole(page: PooledPage, leaseId: string): void {
  page.onDocumentNavigated?.(() => {
    clearConnectFailure(leaseId);
  });
  page.onConsole?.((text, locationUrl) => {
    recordConnectFailure(leaseId, connectFailureFromConsole(text, locationUrl));
  });
}

/** The first connect module load failure recorded for `leaseId`, or undefined if none occurred. */
export function connectFailureOf(leaseId: string): ConnectModuleFailure | undefined {
  return failures.get(leaseId);
}

/** Drop any recorded connect module failure for `leaseId` (on navigation or lease close). */
export function clearConnectFailure(leaseId: string): void {
  failures.delete(leaseId);
}
