import { NET_CANCELLED_FIELD } from '@reticlehq/core/page';

/** The names the platform gives the two errors an aborted signal can raise. */
const AbortName = { ABORT: 'AbortError', TIMEOUT: 'TimeoutError' } as const;

function nameOf(value: unknown): unknown {
  return 'object' === typeof value && value !== null && 'name' in value ? value.name : undefined;
}

/** The error code a library gives its own timeout: axios aborts its fetch adapter with it. */
const TIMEOUT_CODE = 'ETIMEDOUT';

function isTimeout(reason: unknown): boolean {
  if (AbortName.TIMEOUT === nameOf(reason)) {
    return true;
  }
  return (
    'object' === typeof reason &&
    reason !== null &&
    'code' in reason &&
    TIMEOUT_CODE === reason.code
  );
}

/** The signal the request runs under: `init` wins over a `Request`, as it does in `fetch`. */
export function signalOf(
  input: RequestInfo | URL,
  init?: RequestInit,
): AbortSignal | null | undefined {
  const signal = init?.signal;
  if (signal !== undefined) {
    return signal;
  }
  return input instanceof Request ? input.signal : undefined;
}

/**
 * `{ cancelled: true }` when the page aborted this rejected fetch itself, else no field (#2789).
 *
 * The signal alone does not decide: a connection can drop just before the page aborts, and that is a
 * failure. So the error must be the signal's own reason, or the platform's `AbortError`. A timeout
 * signal is a failure too, because the page still wanted the answer. The ceiling: an app that aborts
 * from its own timer, with no `TimeoutError` or `ETIMEDOUT` reason, looks the same as a Stop button.
 */
export function cancelledFields(
  signal: AbortSignal | null | undefined,
  error: unknown,
): Record<string, unknown> {
  if (true !== signal?.aborted || isTimeout(signal.reason)) {
    return {};
  }
  const byPage = Object.is(error, signal.reason) || AbortName.ABORT === nameOf(error);
  return byPage ? { [NET_CANCELLED_FIELD]: true } : {};
}

/** OPENED to LOADING. A request that ended is DONE, or UNSENT again after `abort()`. */
export function xhrRunning(xhr: XMLHttpRequest): boolean {
  return xhr.readyState >= 1 && xhr.readyState <= 3;
}
