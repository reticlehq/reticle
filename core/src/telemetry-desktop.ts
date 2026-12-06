/**
 * Reticle Desktop's own telemetry: `desktop_opened`, `desktop_task_ended`,
 * `desktop_access_changed`, `desktop_tour_step` and `desktop_signin_changed`. The app POSTs them to
 * the engine it bundles (`DESKTOP_EVENT_PATH`); the engine checks the body against
 * `DesktopEventRequestSchema` and sends it like its own events, so every opt-out applies.
 *
 * The names are defined here and `TelemetryEventKind` takes them from here, so the request
 * schema names the kinds without copying them (and without importing telemetry.ts, which imports
 * this file through telemetry-signals.ts).
 */
import * as z from 'zod';
import { CountBucket } from './telemetry-signals.js';

/**
 * Local-only: the app POSTs `{ event, desktop }` here, to the engine it bundles. JSON only, the same
 * trust tier as `DRIVE_PATH`.
 */
export const DESKTOP_EVENT_PATH = '/desktop/event';

/** The desktop kinds. `TelemetryEventKind.DESKTOP_*` are these. */
export const DesktopEventName = {
  OPENED: 'desktop_opened',
  TASK_ENDED: 'desktop_task_ended',
  /** The person allowed or blocked an app or a command for agents (Settings, Permissions). */
  ACCESS_CHANGED: 'desktop_access_changed',
  /** A step of the first-use tour was shown, skipped or finished. */
  TOUR_STEP: 'desktop_tour_step',
  /** Sign-in moved to another state. */
  SIGNIN_CHANGED: 'desktop_signin_changed',
} as const;
export type DesktopEventName = (typeof DesktopEventName)[keyof typeof DesktopEventName];

/**
 * The desktop kinds as `TelemetryEventKind` names them. telemetry.ts spreads this object into the
 * kinds and into the session-scoped set, so a new desktop kind cannot be left out of either.
 */
export const DesktopEventKind = {
  DESKTOP_OPENED: DesktopEventName.OPENED,
  DESKTOP_TASK_ENDED: DesktopEventName.TASK_ENDED,
  DESKTOP_ACCESS_CHANGED: DesktopEventName.ACCESS_CHANGED,
  DESKTOP_TOUR_STEP: DesktopEventName.TOUR_STEP,
  DESKTOP_SIGNIN_CHANGED: DesktopEventName.SIGNIN_CHANGED,
} as const;

/** Where a Reticle Desktop task started. */
export const DesktopTaskFrom = {
  /** The box on the app's Home page. */
  HOME: 'home',
  /** The launcher (Option+Space) over any app. */
  LAUNCHER: 'launcher',
  /** The first-use tour. */
  TOUR: 'tour',
  /** More words in the chat of a task. */
  CHAT: 'chat',
} as const;
export type DesktopTaskFrom = (typeof DesktopTaskFrom)[keyof typeof DesktopTaskFrom];

/** How a Reticle Desktop task ended for the person, in the words of the app's reply. */
export const DesktopTaskResult = {
  PROVED: 'proved',
  BROKE: 'broke',
  NOT_PROVED: 'not_proved',
  ANSWERED: 'answered',
  STOPPED: 'stopped',
} as const;
export type DesktopTaskResult = (typeof DesktopTaskResult)[keyof typeof DesktopTaskResult];

/** What the person allowed or blocked: an app an agent may open, or a program it may run. */
export const DesktopAccessKind = {
  APP: 'app',
  COMMAND: 'command',
} as const;
export type DesktopAccessKind = (typeof DesktopAccessKind)[keyof typeof DesktopAccessKind];

/** A step of the first-use tour, in its order. */
export const DesktopTourStep = {
  WELCOME: 'welcome',
  YOUR_WORK: 'your_work',
  FIRST_TASK: 'first_task',
  WATCH: 'watch',
  CONTROL: 'control',
  ASK: 'ask',
  PROOF: 'proof',
  QUICK_TASK: 'quick_task',
  READY: 'ready',
} as const;
export type DesktopTourStep = (typeof DesktopTourStep)[keyof typeof DesktopTourStep];

/** What happened at a tour step. */
export const DesktopTourAction = {
  SHOWN: 'shown',
  /** The person pressed "Skip the tour" at this step. */
  SKIPPED: 'skipped',
  /** The person ended the tour at its last step. */
  FINISHED: 'finished',
} as const;
export type DesktopTourAction = (typeof DesktopTourAction)[keyof typeof DesktopTourAction];

/** A state of sign-in that the app moved to. */
export const DesktopSignIn = {
  STARTING: 'starting',
  WAITING_FOR_BROWSER: 'waiting_for_browser',
  SIGNED_IN: 'signed_in',
  DID_NOT_FINISH: 'did_not_finish',
  OFFLINE: 'offline',
  SESSION_ENDED: 'session_ended',
} as const;
export type DesktopSignIn = (typeof DesktopSignIn)[keyof typeof DesktopSignIn];

/**
 * The desktop app's own moments (`DesktopEventName`). Enums, a version and two
 * flags only: never the task's words, a page address or a setting's value.
 */
export const DesktopEventSchema = z
  .object({
    /** The app's own version, `MAJOR.MINOR.PATCH`. Only on `desktop_opened`. */
    version: z
      .string()
      .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)
      .optional(),
    /** The first open on this computer. Only on `desktop_opened`. */
    first: z.boolean().optional(),
    /** Signed in to Reticle when it opened. Only on `desktop_opened`. */
    signedIn: z.boolean().optional(),
    /** Only on `desktop_task_ended`. */
    from: z.nativeEnum(DesktopTaskFrom).optional(),
    result: z.nativeEnum(DesktopTaskResult).optional(),
    /** How many actions the run did, bucketed. */
    actions: z.nativeEnum(CountBucket).optional(),
    /** Only on `desktop_access_changed`: an app or a command. Never its name. */
    access: z.nativeEnum(DesktopAccessKind).optional(),
    /** Only on `desktop_access_changed`: allowed (true) or blocked (false). */
    allowed: z.boolean().optional(),
    /** Only on `desktop_access_changed`: a program that runs any code (python3, bash, open). */
    broad: z.boolean().optional(),
    /** Only on `desktop_tour_step`. */
    tourStep: z.nativeEnum(DesktopTourStep).optional(),
    tourAction: z.nativeEnum(DesktopTourAction).optional(),
    /** Only on `desktop_signin_changed`. */
    signIn: z.nativeEnum(DesktopSignIn).optional(),
  })
  .strict();
export type DesktopEvent = z.infer<typeof DesktopEventSchema>;

/** The body Reticle Desktop POSTs to its engine's `DESKTOP_EVENT_PATH`: one of its kinds. */
export const DesktopEventRequestSchema = z
  .object({
    event: z.nativeEnum(DesktopEventName),
    desktop: DesktopEventSchema,
  })
  .strict();
export type DesktopEventRequest = z.infer<typeof DesktopEventRequestSchema>;
