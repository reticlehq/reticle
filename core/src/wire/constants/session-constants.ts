/**
 * Session lifecycle, health, control, and lease constants. Re-exported from the package index.
 */

/**
 * Live-control: per-session lifecycle state (server-owned). The presenter panel mirrors it.
 * `active → paused → active … → ended`; `ended` is terminal.
 */
export const SessionState = {
  ACTIVE: 'active',
  PAUSED: 'paused',
  ENDED: 'ended',
} as const;
export type SessionState = (typeof SessionState)[keyof typeof SessionState];

/** Narrow an unknown wire value to a SessionState (no zod needed at this membership boundary). */
export function isSessionState(value: unknown): value is SessionState {
  return (
    value === SessionState.ACTIVE || value === SessionState.PAUSED || value === SessionState.ENDED
  );
}

/**
 * Sentinel session label meaning "give this tab its own unique id". The SDK maps it (and an absent
 * label) to a per-tab id so several tabs — a human tab + an Reticle-driven tour, a Director-cut popup —
 * never collide on one session id. Pass an explicit label only when tabs should intentionally share.
 */
export const SESSION_AUTO = 'auto';

/** Live-control: kinds a human can emit from the panel (the `kind` of a HUMAN_CONTROL event). */
/**
 * What the agent reads when the person presses "Done" on the HUD at the end of their turn: a
 * HUMAN_CONTROL `message` with this text. The computer realm and the browser HUD send the same.
 */
export const HUMAN_DONE =
  'Done: the person finished what you asked for on the HUD. Read the screen again.';

export const HumanControlKind = {
  PAUSE: 'pause',
  RESUME: 'resume',
  END: 'end',
  /**
   * A note the human typed for the agent. Only an older SDK sends it: the current HUD has no note
   * box. Protocol 1 still accepts that SDK, so keep this kind. Without it, its notes are dropped
   * with no error.
   */
  MESSAGE: 'message',
  /** Human clicked ▶ on a saved flow in the panel — replay it (no agent). `text` carries the name. */
  REPLAY: 'replay',
  /**
   * Human asked the panel to push to the dashboard NOW, rather than waiting for the sync timer.
   *
   * The timer already keeps the dashboard current on its own, so this is not how sync happens — it
   * is how somebody watching the panel stops wondering whether it is happening. Carries nothing:
   * what to send is the daemon's question, and a panel that named artifacts could disagree with it.
   */
  SYNC: 'sync',
  /**
   * Human pressed Sign in in the panel. Carries nothing.
   *
   * A page cannot write `~/.reticle`, so the panel used to copy `reticle connect` and stop there: a
   * dead end for anybody who does not live in a terminal. The daemon owns the credential, so it
   * starts the same browser approval flow `reticle connect` does and the panel repaints when it lands.
   */
  SIGNIN: 'signin',
  /**
   * Human flipped the harness switch in the panel. `text` carries `on` or `off`.
   *
   * The panel does NOT keep this state. It emits the intent and the daemon writes it to the
   * platform, because the same preference is settable from the dashboard and two writable copies of
   * one switch is two sources of truth — the HUD would disagree with the console the first time
   * somebody used both, and neither would be wrong. So: the console and the panel both WRITE
   * through to the platform, and both READ what it says.
   *
   * Carries the desired state rather than meaning "toggle". A toggle sent twice by a double-click
   * lands back where it started; an explicit `on` is idempotent, which is what a flaky connection
   * and an impatient finger both need.
   */
  HARNESS: 'harness',
  /**
   * Human pressed Run Harness in the panel. `text` carries the persona, or nothing. The daemon asks
   * the platform for the drive's grant and starts it exactly as an agent's explore would.
   */
  HARNESS_RUN: 'harness-run',
  /** Human pressed Stop on the drive running in this tab. Carries nothing. */
  HARNESS_STOP: 'harness-stop',
  /**
   * Human pressed Link this project on the Harness page. Carries nothing: the daemon links the
   * project of the tab that asked, as `reticle connect` would from that folder, and every panel
   * repaints when the link file lands.
   */
  HARNESS_LINK: 'harness-link',
  /**
   * The person answered an agent's ask (a card at the pointer or in a chat). `askId` names the ask;
   * `value` carries the text or the chosen option ids, or `skipped` says there is no answer. A secret
   * ask never sends its value here: Reticle fills the field itself and the agent learns only that.
   */
  ANSWER: 'answer',
  /** The person started using the app the agent drives. The agent's next action waits. Carries nothing. */
  TAKEOVER: 'takeover',
  /** The person gave the controls back. `changes` lists what they changed, so the agent goes on from there. */
  HANDBACK: 'handback',
  /** Reserved: a transcript the person spoke to the agent. Read as a message until voice ships. */
  VOICE_MESSAGE: 'voice-message',
} as const;
export type HumanControlKind = (typeof HumanControlKind)[keyof typeof HumanControlKind];

/**
 * The kinds of question an agent may put to a person when it yields (`ask` on reticle_session yield).
 * One kind per card the HUD draws. A bare `note` with mode "ask" is TEXT, as it always was.
 */
export const AskKind = {
  /** Free text. */
  TEXT: 'text',
  /** A password or a code. Reticle fills `target` itself; the agent only learns it was filled. */
  SECRET: 'secret',
  /** One of 2 to 9 options. */
  CHOICE: 'choice',
  /** Any of 2 to 9 options. */
  MULTI: 'multi',
  /** Allow or deny one action the agent is about to take. */
  CONFIRM: 'confirm',
} as const;
export type AskKind = (typeof AskKind)[keyof typeof AskKind];

/**
 * How a secret ask was answered, sent as the ANSWER's `text` (a secret's value never travels).
 * FILLED: the person typed it on the card and the page filled the field. TYPED: they typed it into
 * the app themselves.
 */
export const SecretAnswer = {
  FILLED: 'filled',
  TYPED: 'typed',
} as const;
export type SecretAnswer = (typeof SecretAnswer)[keyof typeof SecretAnswer];

/**
 * The narration `level` that marks the agent's reason for its next step (`why` on an act tool). The
 * HUD shows it under the step in the pointer tip; an older SDK shows it as a plain note.
 */
export const NARRATION_WHY = 'why';

/**
 * The narration levels that tell a watching tab the agent went to drive Reticle's own browser (a
 * lease), and came back. The run bar of that tab says where the work is; an older SDK shows the
 * words as a plain note, as it always did.
 */
export const NARRATION_ELSEWHERE = 'elsewhere';
export const NARRATION_HERE = 'here';

/** Bounds of an ask: what a card at the pointer can show, and a person can answer with one key. */
export const ASK_LIMITS = {
  MAX_QUESTION_LENGTH: 300,
  MAX_WHY_LENGTH: 300,
  MIN_OPTIONS: 2,
  MAX_OPTIONS: 9,
  MAX_OPTION_LENGTH: 120,
  MAX_ID_LENGTH: 64,
  MAX_ANSWER_LENGTH: 2000,
  /** Lines in a handback's list of changes: enough to act on, short enough for one tool result. */
  MAX_CHANGES: 20,
  MAX_CHANGE_LENGTH: 200,
} as const;

/**
 * Human review marks: the durability tier of the anchor that pins a mark to an element. Mirrors the
 * browser's auto-anchor AnchorStrategy values (testid > component@source > role > position) so the
 * agent draining a mark knows how trustworthy the element address is. Wire-owned here because the
 * mark crosses browser → bridge → agent; the browser maps its synthesized anchor onto these.
 */
export const MarkAnchorStrategy = {
  TESTID: 'testid',
  COMPONENT: 'component',
  ROLE: 'role',
  POSITION: 'position',
} as const;
export type MarkAnchorStrategy = (typeof MarkAnchorStrategy)[keyof typeof MarkAnchorStrategy];

/** Human review marks: lifecycle of a mark in the server-side review store. */
export const MarkStatus = {
  /** Flagged by the human, not yet addressed by the agent. */
  PENDING: 'pending',
  /** The agent claimed the mark as fixed (reticle_review resolve). Terminal. */
  RESOLVED: 'resolved',
} as const;
export type MarkStatus = (typeof MarkStatus)[keyof typeof MarkStatus];

/**
 * SDK page-health heartbeat cadence (native timer) and the server's
 * throttle threshold. Kept named so the server's staleness check can be reasoned about
 * against the SDK's heartbeat (≈ 2 missed heartbeats ⇒ throttled).
 */
export const SESSION_HEALTH = {
  HEARTBEAT_MS: 5_000,
  /** lastSeenMs beyond this ⇒ throttled (≈ 2 missed heartbeats). */
  STALE_THRESHOLD_MS: 12_000,
  /**
   * Fraction of the event ledger's cap past which its size is reported on the health block.
   *
   * A quarter, not a near-miss threshold. The point is to be visible while there is still room to
   * act: a ledger reported only at 90% of its cap tells an agent about a problem it can no longer
   * do anything about, and the case this exists for (a repeating error writing as fast as it can) crosses
   * the last tenth in minutes. Below a quarter the field is absent, so a healthy session carries
   * nothing.
   */
  LEDGER_NOTICE_FRACTION: 0.25,
} as const;

/**
 * Server-authoritative session liveness. The browser-side idle timer is throttled in a backgrounded
 * tab and dies entirely if the agent (MCP client) kills the bridge — so the Node server (immune to
 * throttling) owns the decision: a session whose AGENT has been idle past `IDLE_END_MS` is reaped and
 * ended via a PRESENTER push (which a throttled tab still receives). `BRIDGE_LOST_MS` is the browser's
 * own fallback: when it cannot reach the bridge for this long (server/agent process gone), it ends the
 * session itself so the HUD never sits "running" forever.
 */
export const SESSION_LIFECYCLE = {
  /**
   * Default agent-idle window before the panel hands back to the human as WAITING. The agent signals
   * this IMMEDIATELY via reticle_session {action:"yield"}; this reaper is only the slow backstop for a forgotten yield, so
   * it's deliberately long (a short window would auto-end a session mid slow-step). reticle_session-tunable.
   */
  IDLE_END_MS: 300_000,
  /** Floor for a tuned idle window (so an agent can't disable the safety net). */
  IDLE_END_MIN_MS: 5_000,
  /** How often the server reaper sweeps sessions for idle/disconnected ones. */
  REAP_INTERVAL_MS: 5_000,
  /** Browser fallback: continuous failure to reach the bridge for this long ⇒ self-end the session. */
  BRIDGE_LOST_MS: 15_000,
  /**
   * Daemon self-shutdown: after this long with NO agent connected, NO browser session, and NO pool
   * lease, the detached daemon tears itself down (closes Chromium + bridge, frees the port, removes its
   * pidfile, exits) so Reticle never lingers eating resources after the editor closes. Long enough to
   * survive brief agent reconnects between turns; overridable via RETICLE_IDLE_SHUTDOWN_MS (0 = never).
   */
  DAEMON_IDLE_SHUTDOWN_MS: 300_000,
  /** How often the daemon checks whether it has gone idle. Unref'd, so it never keeps the process up. */
  DAEMON_IDLE_CHECK_MS: 30_000,
  /**
   * An agent that attached this recently still counts as attached for the idle check. A client that
   * starts a new MCP proxy for each turn (Codex) detaches between turns, and a used daemon must not
   * exit and cold-start again for each turn.
   */
  DAEMON_AGENT_RECENT_MS: 1_800_000,
} as const;

/**
 * Coding-agent session hygiene thresholds. Coding agents (Claude Code, Codex, Cursor) often
 * complete their task and close their context without calling reticle_session {action:"end"}. These constants
 * drive two passive reminder layers: a one-time session_lease on first call, and recurring
 * session_age_warning fields after WARN_AFTER_MS.
 */
export const SESSION_LEASE = {
  /** ms after which age warnings appear on every session-bound tool result. */
  WARN_AFTER_MS: 600_000, // 10 minutes
  /** ms after which reticle_sessions marks a session as stale. */
  STALE_AFTER_MS: 1_800_000, // 30 minutes
} as const;

/** Why the SDK emitted a PAGE_HEALTH event. */
export const HealthReason = {
  VISIBILITY: 'visibilitychange',
  FOCUS: 'focus',
  BLUR: 'blur',
  HEARTBEAT: 'heartbeat',
  INITIAL: 'initial',
} as const;
export type HealthReason = (typeof HealthReason)[keyof typeof HealthReason];

/**
 * The one thing to DO when nothing is connected — the executable half of the no-session diagnosis.
 *
 * The prose diagnosis tells the cases apart well, and an agent still has to translate it into a
 * command. This is that command's kind, so the agent branches on a value instead of on a sentence.
 * Wire-owned because it crosses daemon → agent on `reticle_sessions`.
 */
export const NoSessionAction = {
  /** Nothing is listening anywhere: the app is not running. Carries the project's own dev script. */
  START_DEV_SERVER: 'start_dev_server',
  /** Something is listening but this project carries no Reticle SDK — wire it first. */
  RUN_INIT: 'run_init',
  /** A wired app is up and no page is loaded — Reticle only ever sees a page a browser has opened. */
  OPEN_APP: 'open_app',
  /** A session was here and went away: reopen the tab, or take a lease. */
  REOPEN_APP: 'reopen_app',
  /**
   * The app IS connected — to another daemon on this machine. Nothing to open, nothing to install.
   *
   * Its own kind because every other action here is wrong for it: the app is running, wired and
   * live, so `open_app`, `run_init` and `start_dev_server` all send the agent to fix something that
   * is not broken, and `reopen_app` points it at a tab that is already open.
   */
  DAEMON_SPLIT: 'daemon_split',
} as const;
export type NoSessionAction = (typeof NoSessionAction)[keyof typeof NoSessionAction];

/** How a tool call started a session that did not exist before the call. */
export const SessionStartedVia = {
  /** The daemon opened a lease on the URL that the call named. */
  LEASE: 'lease',
} as const;
export type SessionStartedVia = (typeof SessionStartedVia)[keyof typeof SessionStartedVia];

/**
 * `sessionStarted` on a `reticle_navigate` result. Present only when the call found no session and
 * opened one, so the agent knows that the tab it now drives is new. The zod schema is in the tool's
 * output schema: zod in this file goes into the first load of every page that loads the SDK.
 */
export interface SessionStarted {
  sessionId: string;
  via: SessionStartedVia;
  /** The page has no Reticle SDK, so the lease supplied one: no component state, no source line. */
  zeroInstall?: boolean;
}

/**
 * The start of the reason the bridge gives when a newer connection takes a session's id. The bridge
 * closes the old socket with it, so a peer can tell "replaced" from "the daemon went away". In
 * `core` because both sides read it: the server writes it, and a peer stops dialling on it.
 */
export const SESSION_REPLACED_PREFIX = 'session replaced by a newer connection';
