import type { WebSocket } from 'ws';
import { noteOwnReload, notePageLoaded } from '@/features/harness/drive-runs.js';
import { asProjectId, type ChannelId, type ImpactSnapshot, type ProjectId } from '@reticlehq/core';
import type { HudViewCommand } from '@reticlehq/core';
import { narrationArgs, type NarrationBy } from './narration-args.js';
import type { HandshakeFacts } from './facts/handshake-facts.js';
import { sdkBehindNote } from '@/command/version/version-skew.js';
import { refusedResult } from './page-commands/undeclared-command.js';
import type { ProductionDrive } from '@/portal/production/production-drive.js';
import { impactSnapshot, recordImpact } from '@/memory/impact/impact-recorder.js';
import { callingAgent } from '@/hooks/coding-agents.js';
import { recordNotes } from './human/notes-ledger.js';
import { commandPayload } from './command-payload.js';
import { LastAct } from './last-act.js';
import { GapLedger } from '@reticlehq/engine/evidence/gap-ledger.js';
import { commandTimeoutMessage, type PageRuntime } from './timing/command-timeout.js';
import { LEASE_ID_PREFIX } from './session-successor.js';
import { readHealthEvent, healthNotices, type SessionHealth } from './session-health.js';
import { MIRRORED_COMMANDS, mirroredArgs, tellDesktops } from './presence/session-mirror.js';

export type { SessionHealth };

/** The HUD does not need 200 frames to watch a counter climb; the last state always lands. */
const IMPACT_PUSH_DEBOUNCE_MS = 700;

import { PendingCommands, CommandTimeoutError } from './page-commands/pending-commands.js';
import { span } from '@/trace.js';
import { keepCallerContextInDaemon, noteToDaemonLog } from './daemon-answers.js';
import {
  isRealmName,
  EventType,
  HumanControlDataSchema,
  HumanMarkDataSchema,
  HudUseDataSchema,
  ReticleCommand,
  parseEventPayload,
  PresenterTone,
  SESSION_HEALTH,
  SESSION_LIFECYCLE,
  SessionState,
  type BrowserBrand,
  type CommandResult,
  type JournalAction,
  type JournalWriteLoss,
  type HelloMessage,
  type HumanControlData,
  type ReticleEvent,
} from '@reticlehq/core';
import { RingBuffer } from '@reticlehq/engine/window/ring-buffer.js';
import type { JournalReader, JournalRecorder } from '@/memory/journal/journal-recorder.js';
import {
  readJournalWriteLoss,
  readQueryEvents,
  windowLost,
  type EventQueryOptions,
} from '@/memory/journal/journal-query.js';
import { type AmbientCounts } from '@reticlehq/engine/window/ambient.js';
import { ObservedState, controlLabelsOf } from './facts/observed-state.js';
import { DepartureNote } from './facts/departure-note.js';
import { recordBrowserLatency, recordSdkFailure } from '@/telemetry/session-metrics.js';
import { noteHudTabClosed, noteHudTabHidden, reportHudUse } from '@/telemetry/hud-events.js';
import { LiveControl, type InboxMessage } from './human/live-control.js';
import { inboxEntryFor } from './human/human-input.js';
export type { InboxMessage } from './human/live-control.js'; // moved; still part of Session's surface
import { ReviewStore, type ReviewMark } from './human/review-store.js';
import { buildSessionRecommendation } from './presence/session-recommendation.js';
import { buildPresenterArgs } from './human/presenter-args.js';
import { buildSessionLease, type SessionLease } from './presence/session-lease.js';
import { sessionAgeWarning } from './presence/session-lease.js';
export type { SessionInfo } from './session-info.js';
import { buildSessionInfo, type SessionInfo } from './session-info.js';
import { notedAct, probeMarkers, withInstrumentation } from './recorded-gaps.js';
import { MAX_SUCCESSOR_HOPS, REBINDABLE_COMMANDS } from './rebind.js';

type Clock = () => number;

const DEFAULT_COMMAND_TIMEOUT_MS = 8000;

/** Prefix on correlated command ids (c1, c2, …) — distinguishes them from mark ids. */
const COMMAND_ID_PREFIX = 'c';

/** Prefix on minted action ids (a1, a2, …) — the journal's action identity, independent of commands. */
const ACTION_ID_PREFIX = 'a';

/**
 * How many consecutive unanswered commands make a tab unresponsive. One is a page that was merely
 * busy for its budget; two in a row with no reply between them is a wedge, and the cost of being
 * wrong about that is one extra browser tab.
 */
const UNRESPONSIVE_AFTER_TIMEOUTS = 2;

/** ws readyState for an OPEN socket — guard fire-and-forget pushes against a closing tab. */
const WS_OPEN = 1;

/**
 * One connected browser tab. Owns its socket, a ring buffer of observations, and the
 * in-flight command map. `clock` is injected so elapsed-time logic stays testable.
 */
export class Session implements HandshakeFacts {
  readonly id: string;
  /**
   * Stable build-stamped project identity; undefined for SDKs old enough to omit it.
   *
   * MINTED HERE. This is one of the two places a projectId enters the daemon with its provenance
   * intact: the field is `projectId` on a zod-parsed HELLO, so the page said what it is. Every
   * downstream reader takes the brand from this property rather than re-blessing a string.
   * Set once more, by `adoptProject`, when a page that said nothing names its project later.
   */
  projectId: ProjectId | undefined;
  /** The project directory the page reported. Absent when the page said nothing. */
  projectRoot: string | undefined;
  /** Take a later HELLO's project id when the first carried none. A set project is kept. */
  adoptProject(projectId: string): boolean {
    if (this.projectId !== undefined) return false;
    this.projectId = asProjectId(projectId);
    return true;
  }
  /**
   * The `.reticle` directory this session's evidence belongs in — impact counters AND capsules.
   * Stamped once, from the project it declared in HELLO, so every counter agrees where it goes.
   * Undefined when nothing could name a project: callers fall back to the daemon's own root.
   */
  artifactRoot: string | undefined;
  /** Same-origin `background` endpoints of this session's project, stamped with `artifactRoot`. */
  background: readonly string[] = [];
  url: string;
  title: string;
  adapters: string[];
  hasCapabilities: boolean;
  // What the page said at HELLO. `HandshakeFacts` holds the reasoning (`undefined` is never "no").
  versionSkew?: string;
  sdkVersion?: string | undefined;
  captureBodies?: boolean | undefined;
  captureErrorBodies?: boolean | undefined;
  channels?: readonly ChannelId[] | undefined;
  commands?: readonly string[] | undefined;
  sourceMapping?: boolean | undefined;
  instrumentation?: HandshakeFacts['instrumentation'];
  readonly redactKeys: readonly string[];

  readonly #socket: WebSocket;
  readonly #clock: Clock;
  readonly #startedAt: number;
  readonly #buffer = new RingBuffer();
  readonly #pending = new PendingCommands();
  readonly #listeners = new Set<(event: ReticleEvent) => void>();
  readonly #disconnectListeners = new Set<() => void>();
  #actionSeq = 0;
  /** Consecutive missed command budgets — free liveness evidence. Any reply resets it. */
  #unansweredCommands = 0;
  #lastSeenAt: number;
  #hidden = false;
  /** Which shell the page reported (PAGE_HEALTH). Undefined until the first report lands. */
  #runtime: PageRuntime | undefined;
  #engine: string | undefined;
  /** Which browser the page said it is (chrome/edge/arc/…). Undefined on an SDK too old to report one. */
  #brand: BrowserBrand | undefined;
  #focused = true;
  /** The desktop window this is and its document's HTTP status, merged from every PAGE_HEALTH. */
  readonly page: ReturnType<typeof readHealthEvent>['page'] = {};
  /** Liveness: wall-clock of the last AGENT command (distinct from browser chatter / lastSeen). */
  #lastAgentActivityAt: number;
  /** Server-side mirror of the agent-tuned idle window, so the reaper honors reticle_session. */
  #idleEndMs: number = SESSION_LIFECYCLE.IDLE_END_MS;
  /** True when the reaper/disconnect ended this session — such an end is revivable; explicit ends are not. */
  #autoEnded = false;
  readonly #live = new LiveControl();
  /** Human review marks: mistakes the human pinned to elements, for the agent to drain and fix. */
  readonly #review = new ReviewStore((marks) => recordNotes(this.artifactRoot, marks));
  #firstCommandDone = false; // whether the session_lease has been returned (fire-once)
  /** The newest journal action: a verdict's screenshot names it, so the run pairs it with its check. */
  lastActionId: string | undefined;
  /** Durable causal-journal recorder; undefined when journaling is off (opt-out or not yet attached). */
  #journal: JournalRecorder | undefined;
  #activeActionId: string | undefined; // action window, held independently of the journal
  /** Read side of the journal, for queries that must survive ring-buffer eviction. */
  #journalReader: JournalReader | undefined;
  /** What this session has learned by watching its own stream: ambient churn + blind-spot levels. */
  readonly #observed = new ObservedState();
  /** Set when a required application precondition (e.g. seedStorage) was not established. */
  #preconditionFailure?: string;
  /**
   * Which document is on screen right now — the one the most recent stamped event was observed under.
   * DERIVED, never announced: the SDK stamps it on events. An unstamped event never clears this.
   */
  #documentId: string | undefined;
  /**
   * The edit epoch of the most recent stamped event. DERIVED for the same reason `#documentId` is.
   * A hot update advances it inside the same document. An unstamped event never clears it.
   */
  #editEpoch: number | undefined;
  readonly #departureNote = new DepartureNote();
  /** Set when a production nonce opened this session: every act then passes the production policy. */
  production: ProductionDrive | undefined;

  constructor(hello: HelloMessage, socket: WebSocket, clock: Clock) {
    this.id = hello.sessionId;
    this.projectId = hello.projectId === undefined ? undefined : asProjectId(hello.projectId);
    this.projectRoot = hello.root;
    this.url = hello.url;
    this.title = hello.title;
    this.adapters = hello.adapters;
    this.hasCapabilities = hello.hasCapabilities ?? false;
    this.sourceMapping = hello.sourceMapping;
    this.instrumentation = hello.instrumentation;
    this.redactKeys = hello.redactKeys ?? [];
    this.#socket = socket;
    this.#clock = clock;
    this.#startedAt = clock();
    this.#lastSeenAt = clock();
    this.#lastAgentActivityAt = clock();
  }

  /** Milliseconds since this session connected — the authoritative buffer clock. */
  elapsed(): number {
    return this.#clock() - this.#startedAt;
  }

  departedTo(): string | undefined {
    return this.#departureNote.read(this.elapsed());
  }
  /** Mark that the SDK was just heard from. Called on every inbound message. */
  touch(): void {
    this.#lastSeenAt = this.#clock();
  }

  /** ms since the SDK last reported anything (distinct from elapsed-since-connect). */
  lastSeenMs(): number {
    return this.#clock() - this.#lastSeenAt;
  }

  /**
   * Record the latest page visibility/focus state from a PAGE_HEALTH event.
   *
   * `runtime` is optional so an older SDK (which does not report it) still works — it simply loses
   * the desktop-specific timeout diagnosis rather than breaking.
   */
  applyHealth(
    hidden: boolean,
    focused: boolean,
    runtime?: string,
    engine?: string,
    brand?: BrowserBrand,
  ): void {
    this.#hidden = hidden;
    this.#focused = focused;
    // Asked of the table, not listed again here. A realm missing from a repeated list is not
    // rejected loudly -- its name is dropped, and every later question about this session answers as
    // though the page never said what it was.
    if (isRealmName(runtime)) {
      this.#runtime = runtime;
    }
    if (engine !== undefined) this.#engine = engine;
    if (brand !== undefined) this.#brand = brand;
  }

  /** The shell (web/electron/tauri) and rendering engine the SDK reported. Undefined on an older SDK. */
  get runtime(): PageRuntime | undefined {
    return this.#runtime;
  }
  get engine(): string | undefined {
    return this.#engine;
  }
  /** The browser brand the SDK reported. Absent (never guessed) when the page did not say. */
  get brand(): BrowserBrand | undefined {
    return this.#brand;
  }

  /** Throttled if the tab is hidden OR we have not heard from it recently. */
  throttled(): boolean {
    return this.#hidden || this.lastSeenMs() > SESSION_HEALTH.STALE_THRESHOLD_MS;
  }

  /** The attachable health block — single source of truth for the tools. */
  health(): SessionHealth {
    const base: SessionHealth = {
      lastSeenMs: this.lastSeenMs(),
      throttled: this.throttled(),
      focused: this.#focused,
      // Carried onto every act/assert result, not just reticle_sessions: skew drops actions
      // SILENTLY, and the fields it contradicts are on the act verdict.
      ...(this.versionSkew === undefined ? {} : { versionSkew: this.versionSkew }),
      // The absence-gated facts: a stuck navigation and an ledger worth naming. Both are absent on
      // a healthy session, and `healthNotices` owns which is which.
      ...healthNotices(this.eventsSince(0), this.elapsed(), this.#journalReader?.ledger?.(), this),
    };
    // attach the escape-hatch hint only when un-scriptable (keeps field absent otherwise).
    const recommendation = buildSessionRecommendation({
      hidden: this.#hidden,
      throttled: base.throttled,
      focused: base.focused,
      // Without this the desktop branch is unreachable in production: every unit test would pass and
      // every real Electron window would still be told to open a browser.
      runtime: this.#runtime,
    });
    return recommendation === undefined ? base : { ...base, recommendation };
  }

  info(): SessionInfo {
    return buildSessionInfo({
      id: this.id,
      url: this.url,
      projectId: this.projectId,
      title: this.title,
      adapters: this.adapters,
      hasCapabilities: this.hasCapabilities,
      runtime: this.#runtime,
      versionSkew: this.versionSkew,
      sdkVersion: this.sdkVersion,
      hidden: this.#hidden,
      page: this.page,
      health: () => this.health(),
      staleMs: () => this.staleMs(),
      pendingMarkCount: () => this.#review.pendingCount(),
      unresponsive: () => this.unresponsive(),
    });
  }

  /**
   * Attached but not answering. A tab can be `connected` with a fresh `lastSeenMs` and still answer
   * nothing: `lastSeenMs` measures the events the SDK streams, not the commands it replies to. Reuse
   * and auto-selection read that as health, so `reticle open` handed a wedged tab back forever and
   * `reticle_session{action:"end"}` — a flag on the record, not on the page — could not help.
   */
  unresponsive(): boolean {
    return this.#unansweredCommands >= UNRESPONSIVE_AFTER_TIMEOUTS;
  }

  /** False once the socket is closing or closed: dropping this record then orphans nothing. */
  socketOpen(): boolean {
    return this.#socket.readyState === WS_OPEN;
  }

  /** Wall-clock age of the session in milliseconds. */
  staleMs(): number {
    return this.#clock() - this.#startedAt;
  }

  /** The document the most recent stamped event was observed under. See `#documentId`. */
  get currentDocumentId(): string | undefined {
    return this.#documentId;
  }

  /** The edit epoch the most recent stamped event was observed under. See `#editEpoch`. */
  get currentEditEpoch(): number | undefined {
    return this.#editEpoch;
  }

  /** Seed/auth precondition failure reason, if any. */
  setPreconditionFailure(reason: string): void {
    this.#preconditionFailure = reason;
  }
  preconditionFailure(): string | undefined {
    return this.#preconditionFailure;
  }

  /** What the rules that decide a verdict need from the daemon. See daemon-answers.ts. */
  readonly note = noteToDaemonLog;
  readonly keepCallerContext = keepCallerContextInDaemon;

  /** Re-stamp an incoming event with server-relative time, buffer it, and fan out. */
  pushEvent(event: ReticleEvent, byteSize?: number): void {
    // Telemetry about the HUD, not evidence about the app: taken off here, before the buffer, so no
    // verdict, settle window or agent read can ever see a person's clicks on Reticle's own panel.
    if (event.type === EventType.HUD_USED) {
      const use = HudUseDataSchema.safeParse(event.data);
      if (use.success) reportHudUse(use.data, this.id);
      return;
    }
    if (event.documentId !== undefined) this.#documentId = event.documentId;
    notePageLoaded(this.id, event, this.#clock());
    if (event.editEpoch !== undefined) this.#editEpoch = event.editEpoch;
    if (event.type === EventType.PAGE_HEALTH) {
      const r = readHealthEvent(event.data);
      Object.assign(this.page, r.page);
      // A hidden tab's HUD is not being looked at: its time stops until the tab is in front again.
      if (r.hidden !== undefined) noteHudTabHidden(this.id, r.hidden);
      this.applyHealth(
        r.hidden ?? this.#hidden,
        r.focused ?? this.#focused,
        r.runtime,
        r.engine,
        r.brand,
      );
    }
    // The in-page half of Reticle reporting its own failure — recorded like a tool error
    // (fingerprinted, variables stripped) so a broken observer is as visible as a broken tool.
    if (event.type === EventType.SDK_FAILED) {
      const sdk = parseEventPayload(EventType.SDK_FAILED, event.data);
      if (sdk.success) recordSdkFailure(sdk.data as { site: string; message: string });
    }
    if (event.type === EventType.HUMAN_CONTROL) {
      // Narrow unknown at the boundary; an invalid/unknown control is ignored (never thrown).
      const parsed = HumanControlDataSchema.safeParse(event.data);
      if (parsed.success) this.applyHumanControl(parsed.data);
    }
    if (event.type === EventType.HUMAN_MARK) {
      // A human pinned a mistake to an element. Narrow at the boundary; an invalid mark is ignored.
      const parsed = HumanMarkDataSchema.safeParse(event.data);
      if (parsed.success) {
        this.#review.add(parsed.data, this.elapsed());
        // Without this the report shows a permanent zero next to a page covered in pins.
        recordImpact({ marks: 1 }, {}, this.artifactRoot);
      }
    }
    if (event.type === EventType.ROUTE_CHANGE) {
      // Keep the reported URL live across SPA navigation. The SDK already emits route.change on
      // pushState/replaceState/popstate; without this the URL stays frozen at the hello value, and
      // URL-based CDP correlation (real input) silently breaks after the first client-side nav.
      const to = event.data['to'];
      if ('string' === typeof to && to.length > 0) this.url = to;
    }
    this.#departureNote.observe(event, this.elapsed());
    const t = this.elapsed();
    const stamped: ReticleEvent = { ...event, t, sessionId: this.id };
    // The recorder attributes the event to the in-flight action (if any) and journals it durably; the
    // returned event carries actionId/attribution so the buffer + all queries see the same causal link.
    // Falls back to the session's own window so attribution survives the journal being switched off.
    const seen = this.#journal?.observe(stamped) ?? stamped;
    const fallback = this.#activeActionId;
    const attributed =
      seen.actionId === undefined && fallback !== undefined
        ? { ...seen, actionId: fallback }
        : seen;
    this.#observed.observe(attributed);
    this.#buffer.push(attributed, t, byteSize);
    // Each subscriber is independent, and this runs inside the websocket's `message` handler — a
    // NON-async callback, so a sync throw here escapes every try/catch the tool call is wrapped in
    // and becomes an uncaughtException, which the daemon answers by exiting. One observer's bug must
    // not cost the fleet its daemon. Same rule the session-ready fan-out already follows.
    for (const listener of this.#listeners) {
      try {
        listener(attributed);
      } catch {
        /* an event observer must never break the session it observes */
      }
    }
  }

  // Passthroughs to ObservedState, which owns the per-session facts that must SURVIVE buffer
  // eviction: refs the agent drove, and what the layer could not see. See observed-state.ts.
  recordActedRef(ref: string): void {
    this.#observed.recordActedRef(ref);
  }
  actedLabels(): ReadonlySet<string> {
    return this.#observed.actedLabels();
  }

  /**
   * Derive the snapshot-shaped label (`button "Deploy"`) from an act reply and remember it.
   *
   * Same shape the interactive snapshot emits, so coverage can match a control the agent drove
   * against the same control after a re-render gave it a different ref.
   */
  private recordActedLabelFrom(result: CommandResult): void {
    for (const label of controlLabelsOf(result.result)) this.#observed.recordActedLabel(label);
    if (result.ok) tellDesktops(this, this.#viewers?.() ?? [], result.result);
  }

  /** A control whose action PROVED its declared consequence — the coverage ledger's `proved`. */
  recordProvedFrom(actPayload: unknown): void {
    for (const label of controlLabelsOf(actPayload)) this.#observed.recordProvedLabel(label);
  }

  provedLabels(): ReadonlySet<string> {
    return this.#observed.provedLabels();
  }

  actedRefs(): ReadonlySet<string> {
    return this.#observed.actedRefs();
  }
  noteRateLimited(dropped: number): void {
    this.#observed.noteRateLimited(dropped, this.elapsed());
  }
  blindSpots(since?: number): Readonly<Record<string, number>> {
    return this.#observed.blindSpots(since);
  }

  /** Learned ambient-churn counts (PredicateSession hook the settle oracle reads). */
  ambientCounts(): AmbientCounts {
    return this.#observed.ambientCounts();
  }

  /** Only what THIS session observed — what teardown accumulates onto the persisted map. */
  ownAmbientCounts(): AmbientCounts {
    return this.#observed.ownAmbientCounts();
  }

  /** Seed the ambient map from the persisted per-app `.reticle/ambient.json` (sharpens across sessions). */
  seedAmbient(counts: AmbientCounts): void {
    this.#observed.seedAmbient(counts);
  }

  /**
   * Attach the durable causal-journal recorder (off by default; wired at session creation). The optional
   * reader is the query fall-through source — pass it to make `queryEvents` survive buffer eviction.
   */
  setJournal(recorder: JournalRecorder, reader?: JournalReader): void {
    this.#journal = recorder;
    this.#journalReader = reader;
  }

  /**
   * Journal-backed event query — the rule itself lives in `readQueryEvents`, beside the merge and
   * filter it is made of. This is how "what did action N cause" is answered after the buffer has
   * dropped the evidence. The sync `eventsSince`/`window` stay for the hot path.
   */
  async queryEvents(options: EventQueryOptions): Promise<ReticleEvent[]> {
    return readQueryEvents(this.#journalReader, this.#buffer, options);
  }

  /** What the durable ledger could not WRITE — see `readJournalWriteLoss` for the rule and why. */
  async journalWriteLoss(): Promise<JournalWriteLoss | undefined> {
    return readJournalWriteLoss(this.#journalReader, this.#buffer);
  }

  /** Open an attribution window: events until finishAction carry the returned (journal-own) id. */
  beginAction(tool: string, args: Record<string, unknown>): string {
    const actionId = this.#mintActionId();
    // Held here, not only in the journal: with the journal off every event was unattributed, and
    // pushEvent reads that as ambient churn the settle oracle then ignores. See action-attribution test.
    this.#activeActionId = actionId;
    this.#journal?.beginAction(actionId, tool, args);
    return actionId;
  }

  /**
   * Record one action WITHOUT opening an attribution window — for a tool that returns a verdict but
   * drives nothing, so no event it observes was caused by it. See `JournalRecorder.recordAction`.
   */
  recordAction(tool: string, args: Record<string, unknown>, effect?: unknown): string {
    const actionId = this.#mintActionId();
    this.#journal?.recordAction(actionId, tool, args, effect);
    return actionId;
  }

  #mintActionId(): string {
    this.#actionSeq += 1;
    this.lastActionId = `${ACTION_ID_PREFIX}${String(this.#actionSeq)}`;
    return this.lastActionId;
  }

  /**
   * How many actions this session has dispatched.
   *
   * The counter that mints journal action ids, not a second one — so it equals the journal's own
   * length, and `reticle_context`'s `step`, whenever this session journals at all.
   */
  get actionCount(): number {
    return this.#actionSeq;
  }

  /** Close the active action window, persisting its action record with the settle outcome. */
  finishAction(effect?: unknown, settled?: boolean, settledInMs?: number): void {
    this.#activeActionId = undefined;
    this.#journal?.finishAction(effect, settled, settledInMs);
  }

  /**
   * The durable action ledger for this session — the ledger the run context is folded out of.
   *
   * `[]` when nothing journals this session (journaling disabled, or an id that is not a safe path
   * segment). An absent ledger reads as an empty run, never as a missing one: the fold simply has
   * nothing to say, which is the honest answer.
   */
  async readJournalActions(): Promise<JournalAction[]> {
    return (await this.#journalReader?.readActions?.()) ?? [];
  }

  /** Flush any buffered journal events to disk (call on session end). */
  async flushJournal(): Promise<void> {
    await this.#journal?.flush();
  }

  eventsSince(cursor: number): ReticleEvent[] {
    return this.#buffer.since(cursor);
  }

  /**
   * What the most recent act was: its cursor, its source, and what it changed inside its target.
   *
   * Exposed as the object rather than six pass-through methods — act writes to it and observe reads
   * from it, and the split between those two tool calls is the whole reason it exists.
   */
  readonly lastAct = new LastAct();
  /**
   * What this app still cannot tell Reticle, as of the most recent verdict.
   *
   * Lives on the session because that is the scope the question belongs to: "am I done with this
   * app" is a session question, and a gap closed halfway through must not follow the agent to the
   * end of it.
   */
  readonly gaps = new GapLedger();

  // ── Server-authoritative liveness (immune to browser-tab throttling) ──────────────

  /**
   * Stamp the wall-clock of the latest AGENT command (called whenever a tool resolves this session).
   * If the reaper had auto-ended the session, a fresh command means the agent is alive again, so the
   * session is REVIVED to ACTIVE. An EXPLICIT end (human/agent reticle_end_session) is terminal and is
   * never revived here.
   */
  markAgentActivity(): void {
    this.#lastAgentActivityAt = this.#clock();
    if (this.#live.isEnded() && this.#autoEnded) {
      this.#autoEnded = false;
      this.setState(SessionState.ACTIVE);
    }
  }

  /** ms since the agent last issued a command against this session (the reaper's idle signal). */
  agentIdleMs(): number {
    return this.#clock() - this.#lastAgentActivityAt;
  }

  /** The agent-idle window after which the reaper ends this session. */
  idleEndMs(): number {
    return this.#idleEndMs;
  }

  /** Tune the idle window (reticle_session). Floored so an agent can't disable the safety net. */
  setIdleEndMs(ms: number): void {
    this.#idleEndMs = Math.max(SESSION_LIFECYCLE.IDLE_END_MIN_MS, Math.floor(ms));
  }

  /**
   * Reaper/disconnect end: terminal like a normal end (pushes PRESENTER ended to the browser, which a
   * throttled tab still receives) but flagged auto-ended so a returning agent revives it. No-op if
   * already ended.
   */
  autoEnd(text?: string, tone: PresenterTone = PresenterTone.WARN): void {
    if (this.#live.isEnded()) return;
    this.#autoEnded = true;
    this.setState(SessionState.ENDED, text, tone);
  }

  eventsInWindow(windowMs: number): ReticleEvent[] {
    return this.#buffer.window(windowMs, this.elapsed());
  }

  /** Buffer honesty: events currently held + cumulative evictions since connect (for false-negative detection). */
  bufferHealth(): { total: number; dropped: number } {
    return this.#buffer.bufferHealth();
  }

  /** Did the event store lose scarce evidence from a window opened at `cursor`? See `windowLost`. */
  lostSince(cursor: number): boolean {
    return windowLost(this.#journalReader, this.#buffer, cursor);
  }

  /**
   * Hold events at/after `cursor` against count-cap eviction until the returned function runs, so a
   * predicate's own match cannot be dropped inside the window it is graded on (#668).
   */
  protectWindow(cursor: number): () => void {
    return this.#buffer.protect(cursor);
  }

  onEvent(listener: (event: ReticleEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.#disconnectListeners.add(listener);
    return () => this.#disconnectListeners.delete(listener);
  }

  /** Send a command to the browser and await its reply (or time out). */
  command(
    name: string,
    args: Record<string, unknown> = {},
    timeoutMs: number = DEFAULT_COMMAND_TIMEOUT_MS,
  ): Promise<CommandResult> {
    // The production policy decides here, where every driven action passes, and never in the page.
    if (this.production === undefined) return this.#dispatch(name, args, timeoutMs);
    return this.production.gate(name, args, (n, a) => this.#dispatch(n, a, timeoutMs));
  }

  #dispatch(name: string, args: Record<string, unknown>, ms: number): Promise<CommandResult> {
    // Recorded here, where every driven action passes (act_sequence and flow replay too). A reload
    // sent from here is ours, so the page coming back is not a person reloading mid-drive.
    const ref = args['ref'];
    if (name === ReticleCommand.ACT && 'string' === typeof ref) this.recordActedRef(ref);
    if (name === ReticleCommand.REFRESH) noteOwnReload(this.id, this.#clock());
    // Refused before it is sent when the page did not declare it. See `undeclared-command.ts`.
    const behind = sdkBehindNote(this.sdkVersion);
    const refused = refusedResult(name, this.commands, `${COMMAND_ID_PREFIX}refused`, behind);
    if (refused !== undefined) return Promise.resolve(refused);
    // The page already re-dialled under this same id. Nothing has been sent yet, so handing the
    // command to the live connection cannot perform anything twice — it is the call the agent would
    // have made itself after a `reticle_sessions` round trip, minus the round trip.
    const successor = this.#liveSuccessor();
    if (successor !== undefined) return successor.command(name, args, ms);
    const id = this.#pending.nextId(COMMAND_ID_PREFIX);
    const payload = commandPayload(id, this.id, name, args);
    // The timeout message is built LAZILY: health can change while a command is in flight, and the
    // diagnosis should describe the page as it was when the command actually gave up.
    const awaited = this.#pending.track(id, ms, () =>
      commandTimeoutMessage(name, ms, {
        url: this.url,
        hidden: this.#hidden,
        lastSeenMs: this.lastSeenMs(),
        leased: this.id.startsWith(LEASE_ID_PREFIX),
        ...(this.#runtime === undefined ? {} : { runtime: this.#runtime }),
      }),
    );
    this.#socket.send(payload);
    const sentAt = Date.now(); // browser-leg timing; see recordBrowserLatency for why it is split out
    // Traced because this is the boundary that decides whether a slow tool call is OUR overhead or
    // the app taking its time — the split telemetry reports in aggregate, made visible per call.
    return span('browser.command', { command: name, sessionId: this.id }, () => awaited)
      .then((result) => {
        // Answered — whatever the reply said, the command channel is alive.
        this.#unansweredCommands = 0;
        // The label is only knowable from the REPLY — the request carries a ref, and a ref dies with
        // the next re-render. Recorded here so coverage survives frameworks that replace nodes.
        if (name === ReticleCommand.ACT) this.recordActedLabelFrom(notedAct(this, result));
        return result;
      })
      .finally(() => recordBrowserLatency(Date.now() - sentAt))
      .catch((error: unknown) => {
        // The replacement landed while this command was on the wire, which is the reported case:
        // `reticle_navigate` reloads the page, the reload sends a fresh HELLO carrying the same id,
        // and the `reticle_snapshot` already in flight is rejected by the displaced session.
        // A TIMEOUT is not a replacement. The catch fired on any rejection, so a command that had
        // simply not been answered in budget was read as "you were replaced, ask again" — and
        // against a page re-dialling in a loop that turned one read into hundreds of commands on the
        // wire, minutes of wall clock, and an answer still quoting the budget it had blown.
        if (error instanceof CommandTimeoutError) this.#unansweredCommands += 1;
        const next = error instanceof CommandTimeoutError ? undefined : this.#liveSuccessor();
        if (next === undefined || !REBINDABLE_COMMANDS.has(name)) throw error;
        // What is LEFT of the caller's budget, not a fresh copy of it. Re-issuing with the original
        // timeout means a caller who granted 8s can wait 16, and across a chain of replacements the
        // total is unbounded — a wait nobody asked for, on the path that exists to save a round trip.
        // A budget already spent means there is nothing left to retry into, so the error stands.
        const remaining = ms - (Date.now() - sentAt);
        if (remaining <= 0) throw error;
        return next.command(name, args, remaining);
      });
  }

  handleResult(result: CommandResult): void {
    // Any reply at all clears the wedge, including one for a command that already timed out: it is
    // still proof that bridge→page→bridge works right now, which is the only thing being claimed.
    this.#unansweredCommands = 0;
    this.#pending.settle(result);
  }

  /** Reject everything still in flight — used on disconnect. */
  rejectAll(reason: string, replaced = false): void {
    this.#pending.rejectAll(reason, replaced);
    noteHudTabClosed(this.id);
    for (const listener of this.#disconnectListeners) listener();
    this.#disconnectListeners.clear();
  }

  /**
   * The connection that took this session's id over, once one has.
   *
   * Set by the bridge at the moment it displaces this session, so the two facts a replaced handle
   * needs — that it was replaced, and by whom — arrive together. Without it, every tool call holding
   * this handle could only report "session replaced by a newer connection claiming the same id", and
   * the caller's only recovery was `reticle_sessions` plus a retry: two round trips to rediscover an
   * id the daemon was already holding, and which had not even changed.
   */
  #successor: Session | undefined;

  succeededBy(next: Session): void {
    // A session is never its own replacement; guarding here keeps `command` from recursing forever
    // if a registry ever re-adds the same object.
    if (next !== this) this.#successor = next;
  }

  /**
   * The replacement, but only while it can actually answer. A successor is never cleared, so without
   * this a session replaced an hour ago hands commands to a closed socket and the caller pays the
   * full timeout to learn it — more than the "session replaced" error it was meant to save.
   */
  #liveSuccessor(): Session | undefined {
    // Walked, not just read one hop. Two replacements in quick succession — a page that reloads
    // twice — leave a CHAIN, and the handle the caller holds points at a session that is itself
    // already displaced. Stopping at the first dead link fails safe and also fails: the open page is
    // one hop further on, and the caller gets back exactly the error this exists to remove.
    //
    // Bounded, because `succeededBy` refuses self-succession but nothing prevents a cycle, and an
    // unbounded walk over one is a hang — which is worse than the error it was trying to avoid.
    let next = this.#successor;
    for (let hops = 0; next !== undefined && hops < MAX_SUCCESSOR_HOPS; hops += 1) {
      if (next.#socket.readyState === WS_OPEN) return next;
      next = next.#successor;
    }
    return undefined;
  }

  /** End this transport without letting a stale socket remove its replacement session. */
  disconnect(reason: string, replaced = false): void {
    // "Longest run" means the longest SESSION, and it used to be fed a single tool call's duration
    // - so the report's superlative was a number in milliseconds that never grew past a click.
    recordImpact({}, { runMs: this.elapsed() }, this.artifactRoot);
    this.rejectAll(reason, replaced);
    try {
      this.#socket.close(1008, reason);
    } catch {
      // A fake or already-closed socket needs no further cleanup.
    }
  }

  // ── Live-control: state machine + human→agent inbox (server-owned) ───────────────

  getState(): SessionState {
    return this.#live.state();
  }

  isPaused(): boolean {
    return this.#live.isPaused();
  }

  isEnded(): boolean {
    return this.#live.isEnded();
  }

  /**
   * Set the lifecycle state and echo it to the panel in ONE PRESENTER push. The SOLE pusher of
   * PRESENTER for a transition. Optional `text` rides the same push (e.g. an end-of-session
   * summary) so a transition never emits two PRESENTER commands.
   */
  setState(next: SessionState, text?: string, tone?: PresenterTone): void {
    this.#live.setState(next);
    this.pushPresenter(next, text, tone);
  }

  /** Push a human note onto the inbox (see LiveControl); the HUD shows it as sent. */
  pushMessage(text: string, extra?: Pick<InboxMessage, 'answer' | 'changes'>): void {
    this.#live.push(text, this.elapsed(), extra);
    this.#repaintNotes();
  }

  /** Queued human notes, cleared as they are read (delivered-once); the HUD shows them as seen. */
  drainInbox(): InboxMessage[] {
    const taken = this.#live.drain(callingAgent());
    if (0 < taken.length) this.#repaintNotes();
    return taken;
  }

  #repaintNotes(): void {
    this.pushImpact(() => impactSnapshot(this.artifactRoot), true);
  }

  /** Diagnostic read of the inbox depth (does not clear). */
  inboxSize(): number {
    return this.#live.size();
  }

  /** Everything the human has said this session, delivered or not. Never clears. */
  inboxHistory(): readonly InboxMessage[] {
    return this.#live.history();
  }

  // ── Human review marks: the "annotate the bug where you see it" inbox (server-owned) ──────────

  /** Human marks still awaiting a fix (oldest first). Reading does not consume — resolveMark does. */
  pendingMarks(): ReviewMark[] {
    return this.#review.pending();
  }

  /** Full mark history (pending + resolved), oldest first. */
  allMarks(): ReviewMark[] {
    return this.#review.all();
  }

  /** Count of pending marks — surfaced as the panel badge / a session-health hint. */
  pendingMarkCount(): number {
    return this.#review.pendingCount();
  }

  /** Retire a mark the agent fixed. True on a real pending → resolved transition; false otherwise. */
  resolveMark(id: string): boolean {
    return this.#review.resolve(id);
  }

  /**
   * Apply a narrowed human control. LiveControl decides the transition; this applies it, so a real
   * change pushes exactly one PRESENTER command and a no-op pushes none.
   */
  applyHumanControl(data: HumanControlData): void {
    const next = this.#live.nextStateFor(data);
    if (next !== undefined) this.setState(next);
    const entry = inboxEntryFor(data); // a message, an answer, a takeover or a handback
    if (entry !== undefined) {
      this.pushMessage(entry.text, entry);
    }
  }

  /**
   * Push the impact record to this tab's HUD. Debounced (a counter needs no 200 frames); the LAST
   * state always lands, because the timer re-reads the store when it fires.
   */
  pushImpact(read: () => ImpactSnapshot | undefined, immediate = false): void {
    const send = (): void => {
      const snapshot = read();
      if (snapshot === undefined) return; // each push carries this tab's own coverage
      const post = (): void =>
        this.#post(ReticleCommand.IMPACT, { snapshot: withInstrumentation(this, snapshot) });
      post();
      void probeMarkers([this]).then((learned) => learned && post()); // what the page carries
    };
    // A new tab's first record goes out at once: debounced, it reads "nothing recorded" over history.
    if (immediate) return send();
    if (this.#impactTimer !== undefined) return;
    this.#impactTimer = setTimeout(() => {
      this.#impactTimer = undefined;
      send();
    }, IMPACT_PUSH_DEBOUNCE_MS);
    this.#impactTimer.unref?.();
  }

  pushPresenter(state: SessionState, text?: string, tone?: PresenterTone): void {
    this.#post(ReticleCommand.PRESENTER, buildPresenterArgs(state, text, tone));
  }
  /** Fire-and-forget a narration row to the live panel (so a resolved mark shows "✓ fixed"). */
  #impactTimer: ReturnType<typeof setTimeout> | undefined;

  /** `mirror: false` for a notice about THIS page (its SDK is behind), which every tab says itself. */
  pushNarration(text: string, mirror = true, by?: NarrationBy, level?: string): void {
    const args = narrationArgs(text, by, level);
    if (mirror) this.#post(ReticleCommand.NARRATE, args);
    else this.#send(ReticleCommand.NARRATE, args);
  }

  /** A HUD replay's progress, or the Harness's drive plan: pictures the HUD redraws as they change. */
  pushView(name: HudViewCommand, args: object): void {
    this.#post(name, { ...args });
  }

  /** The one-time lease block on the first agent command, then undefined forever after. */
  takeSessionLease(): SessionLease | undefined {
    if (this.#firstCommandDone) return undefined;
    this.#firstCommandDone = true;
    return buildSessionLease(this.id, this.#startedAt);
  }

  /** The age reminder spliced onto session-bound results, so the agent cleans up without polling. */
  ageWarning(): string | undefined {
    return sessionAgeWarning(this.id, this.#clock() - this.#startedAt);
  }

  /**
   * The tabs that should SEE what this session is told, supplied by the SessionManager.
   *
   * `reticle drive` attaches to the running daemon and is handed a pooled HEADLESS context, so the
   * whole HUD feed — the narration, the counters, the bug that was just raised — went to a browser
   * with nobody in front of it, while the developer's own tab showed nothing. The feed is now a
   * per-project broadcast: the driven tab is still the only one DRIVEN, and any other tab of the
   * same app is a viewer.
   */
  #viewers: (() => Session[]) | undefined;

  /** Wired by SessionManager.add, the one place every session registers. */
  setViewers(read: () => Session[]): void {
    this.#viewers = read;
  }

  /**
   * Fire-and-forget command send, NOT registered in #pending. Mirrored to this project's other tabs
   * for the commands that REPORT what happened. PRESENTER is not among them: it says "the agent is
   * driving THIS tab", and a viewer that showed it would be claiming something untrue about itself.
   */
  #post(name: string, args: Record<string, unknown>): void {
    this.#send(name, args);
    if (!MIRRORED_COMMANDS.has(name)) return;
    for (const viewer of this.#viewers?.() ?? []) {
      if (viewer === this) continue;
      // Straight to the raw send, so a mirrored row is never mirrored again.
      viewer.#send(name, name === ReticleCommand.NARRATE ? mirroredArgs(this.id, args) : args);
    }
  }

  #send(name: string, args: Record<string, unknown>): void {
    if (this.#socket.readyState !== WS_OPEN) return;
    // Shares the same counter as tracked commands, so a fire-and-forget id can never collide with
    // one that IS awaiting a reply.
    // Recorded HERE rather than at the tool call sites: this is the one place every driven action
    // passes through, so act_sequence and flow replay count too. Doing it per-tool missed both, and
    // an under-counted "exercised" reports worse coverage than reality — the safe direction, but
    // still wrong, and it made the number depend on which tool the agent happened to use.
    if (name === ReticleCommand.ACT) {
      const ref = args['ref'];
      if ('string' === typeof ref) this.recordActedRef(ref);
    }
    const id = this.#pending.nextId(COMMAND_ID_PREFIX);
    const payload = commandPayload(id, this.id, name, args);
    try {
      this.#socket.send(payload);
    } catch {
      // A closing/closed tab must never break event routing for the session.
    }
  }
}
