import {
  DROPPED_PRE_ATTACH_FIELD,
  EventType,
  PRE_ATTACH_FIELD,
  RETICLE_PRE_ATTACH_ERRORS,
  TRANSPORT_LIMITS,
} from '@reticlehq/core/page';
import { observeSafely, type Emit, type Teardown } from './types.js';
import { safeStringify } from '@/security/serialization.js';
import { capturedMethod, requireCapturedMethod } from '@/util/captured-method.js';
import { createRepeatLimiter, type ErrorIdentity } from './error-repeats.js';
import { errorText } from '@/util/error-text.js';

type ConsoleMethod = 'log' | 'warn' | 'error' | 'info' | 'debug' | 'assert';

/** The DOM event a CSP violation arrives as, and the `kind` it is reported under. */
const CSP_VIOLATION_EVENT = 'securitypolicyviolation';
/** The window event for a rejected promise nobody awaited; also the `kind` of the error it reports. */
const REJECTION_EVENT = 'unhandledrejection';
/**
 * The `digest` prefix Next.js gives its control-flow throws: `redirect()` and `notFound()`
 * (`NEXT_HTTP_ERROR_FALLBACK;404` on Next.js 15 and later). Next.js cancels
 * the rejection and navigates, so it is not a failure. Only these are skipped when cancelled: a page
 * or library that cancels every rejection would otherwise hide real failures from a console check.
 */
const CONTROL_FLOW_DIGEST = /^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR)/;
/** `disposition` of a report-only policy: the browser reported the resource and did not block it. */
const REPORT_ONLY = 'report';
/** The prefix DevTools puts on a failed `console.assert`. */
const ASSERTION_FAILED = 'Assertion failed';

const METHOD_EVENT: Record<ConsoleMethod, EventType> = {
  log: EventType.CONSOLE_LOG,
  warn: EventType.CONSOLE_WARN,
  error: EventType.CONSOLE_ERROR,
  // info/debug are captured for the raw console channel but excluded from summaries/deviation reports
  // (low signal — most apps chatter here). Lean: no stack, like log/warn.
  info: EventType.CONSOLE_INFO,
  debug: EventType.CONSOLE_DEBUG,
  // A FAILED console.assert is an error in DevTools ('Assertion failed: ...'); a passing one prints nothing.
  assert: EventType.CONSOLE_ERROR,
};

/** One argument as DevTools prints it after `%s`, or on its own. */
function argText(a: unknown): string {
  if ('string' === typeof a) {
    return a;
  }
  if (a instanceof Error) {
    return a.message;
  }
  return safeStringify(a);
}

/** The printf-style specifiers DevTools applies when the first argument is a string. */
const FORMAT_SPECIFIER = /%[sdifoOc%]/g;

const SPEC_PERCENT = '%%';
const SPEC_STRING = '%s';
const SPEC_DECIMAL = '%d';
const SPEC_INTEGER = '%i';
const SPEC_FLOAT = '%f';
const SPEC_STYLE = '%c';

/**
 * `Number(arg)` as DevTools prints it for `%d`/`%i`/`%f`: a value that cannot convert (a null-prototype
 * object, a Symbol, a throwing `valueOf`) is `NaN`, not an exception that would drop the whole event.
 */
function numberOf(arg: unknown): number {
  try {
    return Number(arg);
  } catch {
    return Number.NaN;
  }
}

/**
 * The message as DevTools shows it: a string first argument is a format string, so
 * `console.error('Failed %s', url)` is "Failed <url>" and a `%c` style is consumed, not printed.
 * A specifier with no argument left stays as written; the arguments it did not use follow, space-separated.
 */
function stringifyArgs(args: unknown[]): string {
  const [first, ...rest] = args;
  if ('string' !== typeof first) {
    return args.map(argText).join(' ');
  }
  let used = 0;
  const message = first.replace(FORMAT_SPECIFIER, (spec) => {
    if (SPEC_PERCENT === spec) {
      return '%';
    }
    if (used >= rest.length) {
      return spec;
    }
    const arg = rest[used];
    used += 1;
    switch (spec) {
      case SPEC_STRING:
        return argText(arg);
      case SPEC_DECIMAL:
      case SPEC_INTEGER:
        return String(Math.trunc(numberOf(arg)));
      case SPEC_FLOAT:
        return String(numberOf(arg));
      case SPEC_STYLE:
        return '';
      default:
        return safeStringify(arg);
    }
  });
  return [message, ...rest.slice(used).map(argText)].join(' ');
}

/** Stacks can be long; cap so a deep async trace never blows the event budget. */
const MAX_STACK_LEN = TRANSPORT_LIMITS.MAX_STACK_LENGTH;

function capStack(stack: string | undefined): string | undefined {
  if (stack === undefined || 0 === stack.length) {
    return undefined;
  }
  return stack.length > MAX_STACK_LEN ? stack.slice(0, MAX_STACK_LEN) : stack;
}

/**
 * `{ stack }` for an Error, capped, and `{}` for anything else. One helper for every path that
 * reports a stack (#1540: the shared shape keeps the SDK inside its first-load budget).
 */
function stackOf(value: unknown): { stack?: string } {
  const stack = value instanceof Error ? capStack(value.stack) : undefined;
  return stack === undefined ? {} : { stack };
}

/**
 * The build plugin's pre-attach error buffer, as the SDK sees it (#1540). `drain` hands back what
 * the page raised before the SDK attached: each kept error event, rejection or `console.error`
 * call goes to the matching handler. Before the first entry it calls `dropped` with the count of
 * the entries it did not keep, and after it with 0.
 */
interface PreAttachBuffer {
  drain: (
    onError: (event: Event) => void,
    onRejection: (event: PromiseRejectionEvent) => void,
    onConsole: (method: ConsoleMethod, args: unknown[]) => void,
    dropped: (count: number) => void,
  ) => void;
}

type ConsoleFn = (...args: unknown[]) => void;

/** Patch console.{log,warn,error} and window error events. Reversible. */
export function installConsole(emit: Emit): Teardown {
  const methods: ConsoleMethod[] = ['log', 'warn', 'error', 'info', 'debug', 'assert'];
  // Each patched method, its original and Reticle's wrapper, for the teardown.
  const installed: [ConsoleMethod, ConsoleFn, ConsoleFn][] = [];
  // The pre-attach fields (#1540): set only while the buffer hands its entries over, and spread
  // FIRST, so they can never replace a field of the event itself.
  let marks: Record<string, unknown> = {};
  // `prefix` goes before the formatted message (a failed assert's ASSERTION_FAILED): the args keep
  // their format string, and the stack still comes from the args themselves.
  const report = (method: ConsoleMethod, args: unknown[], prefix?: string): void => {
    observeSafely(() => {
      let message = stringifyArgs(args);
      if (undefined !== prefix) {
        message = 0 === args.length ? prefix : `${prefix}: ${message}`;
      }
      emit(METHOD_EVENT[method], {
        ...marks,
        message,
        // Only console.error carries a stack, of its first Error argument — the diagnosis case,
        // near-zero cost. log/warn stay lean.
        ...('error' === method || 'assert' === method
          ? stackOf(args.find((arg) => arg instanceof Error))
          : {}),
      });
    });
  };

  for (const method of methods) {
    // Store the true original for teardown identity; call through a bound copy. Read as a stored
    // VALUE rather than a method reference — see capturedMethod for why that distinction is the
    // honest way to say "I am detaching this deliberately and putting it back".
    // `assert` is the one method a page's own console shim can legitimately lack, so a missing one
    // is skipped rather than thrown on: a throw here would leave the five methods already patched
    // with no teardown and the window listeners never registered.
    const original =
      'assert' === method
        ? capturedMethod<(...args: unknown[]) => void>(console, method)
        : requireCapturedMethod<(...args: unknown[]) => void>(console, method);
    if (undefined === original) {
      continue;
    }
    const callOriginal = original.bind(console);
    const wrapper = (...args: unknown[]): void => {
      // The message reaches the console FIRST, outside the guard — storage.ts's ordering, and for the
      // same reason. `stringifyArgs` walks arbitrary app objects, so one hostile getter or revoked
      // proxy would otherwise throw out of the app's own `console.log` before it had logged anything.
      callOriginal(...args);
      if ('assert' === method) {
        // Only a FALSY first argument fails the assertion; the rest is the message, which DevTools
        // prefixes with ASSERTION_FAILED. `console.assert(true, ...)` prints nothing, so it emits nothing.
        if (false === Boolean(args[0])) {
          const [, ...detail] = args;
          report(method, detail, ASSERTION_FAILED);
        }
        return;
      }
      report(method, args);
    };
    installed.push([method, original, wrapper]);
    console[method] = wrapper;
  }

  // One uncaught error repeating is one fact. Recording an error can raise the same error, so this
  // path can feed itself until a disk fills (#986). Per-installation, so a
  // teardown and re-connect starts clean.
  const repeats = createRepeatLimiter();
  /**
   * Emit an uncaught error unless it is a repeat already reported enough times.
   *
   * The payload IS the identity: every field that distinguishes two occurrences is a field the
   * event already carries, so there is nothing to keep in step between them.
   */
  const emitError = (payload: ErrorIdentity): void => {
    const decision = repeats.admit(payload);
    if (!decision.emit) {
      return;
    }
    emit(EventType.ERROR_UNCAUGHT, {
      ...marks,
      ...payload,
      ...(undefined === decision.repeats ? {} : { repeats: decision.repeats }),
    });
  };

  const onError = (event: Event): void => {
    // A SUBRESOURCE that failed to load — `<img>`, `<script>`, `<link>`, media. The browser writes
    // these to the console and none of them passes through a console method, so patching console
    // cannot see them. They dispatch on the ELEMENT and do not bubble, which is why this listener
    // is registered in the CAPTURE phase: a bubble-phase listener on `window` never runs for one,
    // and `console absent` came back green on pages visibly full of red.
    //
    // Told apart from a real script error by the event's own type, not by guessing: a script that
    // loaded and then threw dispatches an `ErrorEvent` carrying `message`/`error`, while a resource
    // failure dispatches a plain `Event` whose target is the element. No double-report either way.
    if (!(event instanceof ErrorEvent)) {
      const target = event.target;
      if (!(target instanceof Element) || target === (document as unknown as Element)) {
        return;
      }
      const tag = target.tagName.toLowerCase();
      const url = target.getAttribute('src') ?? target.getAttribute('href') ?? '';
      observeSafely(() => {
        const message = `<${tag}> failed to load${0 === url.length ? '' : `: ${url}`}`;
        emitError({ message, kind: 'resource', ...(0 === url.length ? {} : { source: url }) });
      });
      return;
    }
    observeSafely(() => {
      emitError({
        message: event.message,
        source: event.filename,
        line: event.lineno,
        ...stackOf(event.error),
      });
    });
  };
  /**
   * Decided AFTER the whole dispatch, not in this listener. Next.js cancels its own control-flow
   * throw (`NEXT_REDIRECT`) with `preventDefault()` and navigates, and the browser logs nothing. Read here, `defaultPrevented` is still false when the page's listener runs after ours,
   * so the verdict showed an error no person sees. A microtask is too early: for a browser-dispatched
   * event, microtasks run between listeners. A zero-delay timer runs after the last one.
   */
  const reportRejection = (event: PromiseRejectionEvent): void => {
    // Inside `observeSafely`: reading `digest` from a page value can throw (a revoked Proxy).
    observeSafely(() => {
      const reason: unknown = event.reason;
      // `Object()` boxes a primitive and maps null to `{}`, so a reason with no digest reads "undefined".
      const digest = String((Object(reason) as { digest?: unknown }).digest);
      if (signal.aborted || (event.defaultPrevented && CONTROL_FLOW_DIGEST.test(digest))) {
        return;
      }
      emitError({
        message: errorText(reason),
        kind: REJECTION_EVENT,
        ...stackOf(reason),
      });
    });
  };
  /**
   * A CSP violation is not a console call, and the browser never routes it through one.
   *
   * DevTools prints it, so a human reading the page sees dozens of them while
   * `reticle_assert({ kind: "console", level: "error", absent: true })` returns a confident pass.
   * That is a false green in the one place the product's claim rests, and
   * `securitypolicyviolation` exists precisely so a page can observe what the browser refused.
   *
   * `blockedURI` is empty for inline content, which is the common case for a script-src violation;
   * it is named rather than reported as a blocked empty string.
   */
  const onViolation = (event: SecurityPolicyViolationEvent): void => {
    const uri = event.blockedURI;
    const what = 0 === uri.length ? 'inline content' : uri;
    // A report-only policy blocked NOTHING: the browser ran the resource and only reported it, and
    // DevTools shows it as a warning. Calling it an error that "blocked" something would be a false
    // red against a page that works.
    const reportOnly = REPORT_ONLY === event.disposition;
    emit(reportOnly ? EventType.CONSOLE_WARN : EventType.CONSOLE_ERROR, {
      // One template for both texts: the two differ only in the prefix and the verb.
      message: `${reportOnly ? '[Report Only] ' : ''}Content Security Policy directive: ${event.violatedDirective} ${reportOnly ? 'would block' : 'blocked'} ${what}`,
      kind: CSP_VIOLATION_EVENT,
      ...(0 === uri.length ? {} : { source: uri }),
    });
  };
  // Capture phase: element `error` events do not bubble, so this is the only registration that
  // sees a failed subresource. Uncaught script errors reach a capturing window listener too, so one
  // registration covers both.
  // One controller for every window listener, so teardown cannot forget one of them.
  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener('error', onError, { capture: true, signal });
  // `reportRejection` runs after the whole dispatch, so the page's own listeners have run: see there.
  window.addEventListener(REJECTION_EVENT, (event) => setTimeout(reportRejection, 0, event), {
    signal,
  });
  // Dispatched on `document` and it bubbles, so a window listener sees it; registered in the
  // capture phase alongside the others so a page that stops propagation on `document` cannot hide
  // one from us.
  window.addEventListener(CSP_VIOLATION_EVENT, onViolation, { capture: true, signal });

  // What the page raised before this observer existed: an entry module that 404'd or threw, a
  // rejection, a `console.error` during start-up (#1540). The build plugin's inline buffer kept it,
  // and hands it over HERE, synchronously, after the listeners above are installed: it stops
  // keeping in the same call, so there is no gap and nothing is reported twice.
  // The buffer is page data, so the SDK writes the fields itself: `preAttach`, and the dropped
  // count only when it is a positive integer. They apply only during this call: a `dropped` that a
  // page keeps and calls later writes to an object no event reads any more.
  observeSafely(() => {
    const mark: Record<string, unknown> = { [PRE_ATTACH_FIELD]: true };
    marks = mark;
    (globalThis as unknown as Record<string, PreAttachBuffer | undefined>)[
      RETICLE_PRE_ATTACH_ERRORS
    ]?.drain(onError, reportRejection, report, (count) => {
      mark[DROPPED_PRE_ATTACH_FIELD] = Number.isInteger(count) && count > 0 ? count : undefined;
    });
  });
  // Outside the guarded call, so a drain that throws still leaves no mark behind.
  marks = {};

  return () => {
    for (const [method, original, wrapper] of installed) {
      // Restore only if console[method] still holds Reticle's wrapper — a logging SDK (Sentry, LogRocket)
      // that wrapped console AFTER connect() must keep its instrumentation on teardown.
      if (console[method] === wrapper) {
        console[method] = original as typeof console.log;
      }
    }
    listeners.abort();
  };
}
