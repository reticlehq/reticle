import { PresenterMode } from '@reticlehq/core/page';
import { nativeSetTimeout, nativeClearTimeout } from '@/timers/native/native-timers.js';
import { BRAND_NAME } from './chrome/presenter-brand.js';
import {
  GlowPhase,
  BorderMode,
  DATA_BUSY,
  BUSY_ON,
  BUSY_OFF,
  GLOW_ON,
  GLOW_OFF,
  DATA_ON,
  GLOW_LABEL_ATTR,
} from './presenter-config.js';

/** Markup for the viewport glow border and its corner Reticle label. */
export function glowHtml(): string {
  return `<div data-reticle-glow><span ${GLOW_LABEL_ATTR} aria-hidden="true">${BRAND_NAME}</span></div>`;
}

/** What the controller needs from the Presenter: the clock, the timing knobs, and callbacks. */
interface GlowDeps {
  now: () => number;
  idleAfterMs: number;
  glowFadeMs: number;
  borderMode: BorderMode;
  /** Called when the glow fades to idle, so the Presenter clears the READING/ACTING chip. */
  setMode: (mode: PresenterMode) => void;
  /** Called when the tab becomes visible so the Presenter can reconcile session liveness. */
  onVisible?: () => void;
}

/**
 * The glow / activity state machine - drives the border shimmer + synthetic-cursor visibility from
 * agent-activity timing. It holds references to the same `#glow`/`#cursor` nodes the
 * Presenter does (both call setAttribute on those elements - the Presenter owns the SESSION border via
 * data-on; this owns the BUSY shimmer via data-busy). A burst flips the glow IN once, holds it (the
 * slow reticle-pulse keeps breathing - no per-action restart/strobe), then fades it OUT once after a quiet
 * window.
 */
export class GlowController {
  #phase: GlowPhase = GlowPhase.IDLE;
  #lastActivityMs = 0;
  #fadeStartMs = 0;
  #idleCheckTimer: number | undefined;
  #fadeTimer: number | undefined;
  #visibilityListeners: AbortController | undefined;
  #glow: HTMLElement | undefined;
  #cursor: HTMLElement | undefined;
  readonly #now: () => number;
  readonly #idleAfterMs: number;
  readonly #glowFadeMs: number;
  readonly #borderMode: BorderMode;
  readonly #setMode: (mode: PresenterMode) => void;
  readonly #onVisible: (() => void) | undefined;

  constructor(deps: GlowDeps) {
    this.#now = deps.now;
    this.#idleAfterMs = deps.idleAfterMs;
    this.#glowFadeMs = deps.glowFadeMs;
    this.#borderMode = deps.borderMode;
    this.#setMode = deps.setMode;
    this.#onVisible = deps.onVisible;
  }

  /** Wire the glow + cursor elements after the Presenter mounts the DOM. */
  setElements(glow: HTMLElement | undefined, cursor: HTMLElement | undefined): void {
    this.#visibilityListeners?.abort();
    this.#visibilityListeners = undefined;
    this.#glow = glow;
    this.#cursor = cursor;
    if (glow !== undefined) {
      this.#visibilityListeners = new AbortController();
      const doc = glow.ownerDocument;
      doc.addEventListener(
        'visibilitychange',
        () => {
          if ('hidden' !== doc.visibilityState) {
            this.sync();
            this.#onVisible?.();
          }
        },
        { signal: this.#visibilityListeners.signal },
      );
    }
  }

  /** Current glow phase (test/diagnostic accessor). */
  phase(): GlowPhase {
    return this.#phase;
  }

  /** Last activity timestamp - read by the Presenter's liveness heartbeat. */
  lastActivityMs(): number {
    return this.#lastActivityMs;
  }

  /** Set the activity baseline WITHOUT entering busy (sessionStart / revive). */
  resetActivity(ms: number): void {
    this.#lastActivityMs = ms;
  }

  /**
   * Record agent activity. Idempotent while busy - only the first activity from idle/fading flips the
   * glow on (no strobe). `ms` lets log read the clock exactly once per row.
   */
  markActivity(ms: number = this.#now()): void {
    this.#lastActivityMs = ms;
    if (this.#phase === GlowPhase.IDLE || this.#phase === GlowPhase.FADING) {
      this.#enterBusy();
    }
    this.#armIdleCheck();
  }

  /** Re-arm the quiet-window idle check (kept for reticle.ts's finally block). */
  scheduleIdle(): void {
    this.#armIdleCheck();
  }

  /**
   * Reconcile glow state against the clock so timers delayed in a background tab cannot leave the
   * glow stuck on when the tab returns to the foreground.
   */
  sync(): void {
    const now = this.#now();
    if (this.#phase === GlowPhase.BUSY) {
      const quietFor = now - this.#lastActivityMs;
      if (quietFor < this.#idleAfterMs) {
        return;
      }
      if (this.#idleCheckTimer !== undefined) {
        nativeClearTimeout(this.#idleCheckTimer);
        this.#idleCheckTimer = undefined;
      }
      if (quietFor >= this.#idleAfterMs + this.#glowFadeMs) {
        this.#setIdleVisuals();
        this.#phase = GlowPhase.IDLE;
        return;
      }
      this.#beginFade(now, this.#idleAfterMs + this.#glowFadeMs - quietFor);
      return;
    }
    if (this.#phase === GlowPhase.FADING) {
      const fadedFor = now - this.#fadeStartMs;
      if (fadedFor >= this.#glowFadeMs) {
        if (this.#fadeTimer !== undefined) {
          nativeClearTimeout(this.#fadeTimer);
          this.#fadeTimer = undefined;
        }
        this.#phase = GlowPhase.IDLE;
      }
    }
  }

  /** Stop timers and clear the busy shimmer, cursor, and mode without detaching visibility hooks. */
  clear(): void {
    this.#clearTimers();
    this.#phase = GlowPhase.IDLE;
    this.#setIdleVisuals();
  }

  /** Clear timers and visibility listeners (called from Presenter.destroy). */
  teardown(): void {
    this.#clearTimers();
    this.#visibilityListeners?.abort();
    this.#visibilityListeners = undefined;
  }

  #clearTimers(): void {
    if (this.#idleCheckTimer !== undefined) {
      nativeClearTimeout(this.#idleCheckTimer);
      this.#idleCheckTimer = undefined;
    }
    if (this.#fadeTimer !== undefined) {
      nativeClearTimeout(this.#fadeTimer);
      this.#fadeTimer = undefined;
    }
  }

  #enterBusy(): void {
    if (this.#fadeTimer !== undefined) {
      nativeClearTimeout(this.#fadeTimer);
      this.#fadeTimer = undefined;
    }
    this.#phase = GlowPhase.BUSY;
    if (this.#borderMode === BorderMode.SESSION) {
      // Session mode: modulate only the shimmer; the base border (data-on) stays session-owned.
      this.#glow?.setAttribute(DATA_BUSY, BUSY_ON);
    } else {
      // back-compat: the busy machine owns the base border.
      this.#glow?.setAttribute(DATA_ON, GLOW_ON);
    }
    // The HUD/log is session-owned (sessionStart/End), NOT toggled here - it stays put on idle.
    this.#cursor?.setAttribute(DATA_ON, GLOW_ON);
  }

  #armIdleCheck(): void {
    if (this.#idleCheckTimer !== undefined) {
      nativeClearTimeout(this.#idleCheckTimer);
    }
    this.#idleCheckTimer = nativeSetTimeout(() => this.#checkIdle(), this.#idleAfterMs);
  }

  #checkIdle(): void {
    this.#idleCheckTimer = undefined;
    if (this.#phase !== GlowPhase.BUSY) {
      return;
    }
    const quietFor = this.#now() - this.#lastActivityMs;
    if (quietFor < this.#idleAfterMs) {
      // Activity landed during the wait; re-arm for only the remaining quiet time.
      this.#idleCheckTimer = nativeSetTimeout(
        () => this.#checkIdle(),
        this.#idleAfterMs - quietFor,
      );
      return;
    }
    this.#beginFade();
  }

  #setIdleVisuals(): void {
    if (this.#borderMode === BorderMode.SESSION) {
      // Session mode: relax the shimmer only; the base border stays on.
      this.#glow?.setAttribute(DATA_BUSY, BUSY_OFF);
    } else {
      // back-compat: fade the base border out.
      this.#glow?.setAttribute(DATA_ON, GLOW_OFF);
    }
    // Do NOT hide the HUD/log on idle - it persists for the whole session (sessionStart/End).
    this.#cursor?.setAttribute(DATA_ON, GLOW_OFF);
    this.#setMode(PresenterMode.IDLE); // clear the READING/ACTING chip when going quiet
  }

  #beginFade(fadeStartMs: number = this.#now(), fadeMs: number = this.#glowFadeMs): void {
    this.#fadeStartMs = fadeStartMs;
    this.#phase = GlowPhase.FADING;
    this.#setIdleVisuals();
    if (this.#fadeTimer !== undefined) {
      nativeClearTimeout(this.#fadeTimer);
    }
    this.#fadeTimer = nativeSetTimeout(() => {
      this.#fadeTimer = undefined;
      if (this.#phase === GlowPhase.FADING) {
        this.#phase = GlowPhase.IDLE;
      }
    }, fadeMs);
  }
}
