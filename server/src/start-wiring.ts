/**
 * The wiring `start` and `startDaemon` share, built in one place so the two entry points cannot drift.
 *
 * Split from `index.ts`: that file is the package's front door and the two entry points; these are
 * the pieces both of them assemble — the browser pool, the drive/real-input provider, the CDP network
 * router, and the per-project lookups the daemon closes over. `daemon-parity.test.ts` checks both
 * entry points still call them.
 */
import { forgetZeroInstall } from '@/portal/session/recorded-gaps.js';
import { answerOwnAsk, askOwner } from '@/portal/session/human/ask-owners.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { worktreeTwins } from './command/cli/config/checkout.js';
import { cpus, homedir } from 'node:os';
import {
  bridgeWsUrl,
  EventType,
  HUD_ELSEWHERE_ARG,
  HumanControlDataSchema,
  HumanControlKind,
  isPeerHello,
  ReticleCommand,
  ReticleDir,
  ReticleEnv,
} from '@reticlehq/core';
import type { Session } from './portal/session/session.js';
import { fetchPlatformConfig } from '@/features/harness/platform-config.js';
import { platformEnvPort } from './memory/cloud/cloud-config.js';
import {
  knownProjectCandidates,
  projectDirectoryFor,
} from './memory/project/artifact-root-resolver.js';
import { createNodeFileSystem } from './memory/project/fs/fs-port.js';
import { claimedArtifactRoots } from './memory/project/root-claims.js';
import { originOf } from './portal/session/session-manager.js';
import { noteDownload } from './portal/session/session-health.js';
import { setBrowserMode, BrowserMode } from './telemetry/browser-mode.js';
import { countRealmOf } from './telemetry/session-metrics.js';
import type { NetworkDetail } from './portal/input/network-detail.js';
import type { StartOptions } from './start-options.js';
import type { Bridge } from './portal/bridge/bridge.js';
import { sdkFixForDirectory } from './command/version/sdk-fix.js';
import { SERVER_VERSION } from './command/version/identity/server-version.js';
import { CdpRealInputProvider, LaunchedRealInputProvider } from './portal/input/real-input.js';
import type { RealInputProvider } from './portal/input/real-input.js';
import { BrowserPool } from './portal/pool/browser-pool.js';
import { playwrightLauncher, resolveMaxContexts } from './portal/pool/playwright-launcher.js';
import { makePageErrorJournal, type PageErrorJournal } from './portal/pool/page-error-journal.js';
import type { PooledPageError } from './portal/pool/pool-contract.js';
import type { BrowserPoolOptions } from './portal/pool/pool-lease.js';
import { resolveLeasedSessionId } from './surface/tools/lease-tools.js';
import {
  readReaderBundle,
  zeroInstallScript as zeroInstallScriptFor,
  type InjectedConnect,
} from './portal/pool/zero-install.js';
import { offLoopbackOrigin } from './portal/pool/context-permissions.js';
import { leaseMarkerOf } from './portal/pool/lease-marker-stamp.js';
import type { NonceMinter } from './portal/production/production-activation.js';
import type { SessionNonces } from './portal/bridge/session-nonces.js';

/**
 * Build the shared browser pool (one headless Chromium, N capped isolated leased contexts). Lazy —
 * no Chromium launches until the first lease — so creating it is free even when never used.
 */
/** Where the zero-install reader connects: this daemon's own bridge, with its pairing token. */
export function readerConnect(port: number, token: string | undefined): InjectedConnect {
  return { url: bridgeWsUrl(port), ...(token === undefined ? {} : { token }) };
}

/**
 * The zero-install script for pages that connect to `reader`, built on first use and kept: the
 * page that needs it is one whose app never connected. Undefined when this install has no reader.
 *
 * Only a loopback page that is not a lease gets the machine's pairing token.
 *
 * A page that is not on loopback gets a nonce minted for its origin. The bridge admits a WebSocket
 * from an origin only while a nonce names it, so the reader on a deployed page was refused with a
 * 403 (#2016). The nonce also keeps the pairing token out of a page that somebody else serves.
 *
 * A leased tab runs its script as an init script in every later document, on any origin it goes
 * to. A lease that started on loopback put the pairing token in that script, so a third-party page
 * that the tab followed a link to held the token. A lease now gets a credential for that one lease
 * id. The bridge admits it only under the lease id, and the pool revokes it at release
 * (`revokeLeaseCredential`). With no minter, a page off loopback gets no credential.
 */
export function zeroInstallLoader(
  reader: InjectedConnect,
  nonces?: Pick<NonceMinter, 'mint'>,
): (url?: string) => string | undefined {
  let script: string | null | undefined;
  return (url) => {
    const origin = offLoopbackOrigin(url);
    // A leased tab's url carries the lease marker. The reader then names the lease itself, so the
    // tab keeps its session when it goes to another origin.
    const lease = url === undefined ? undefined : leaseMarkerOf(url);
    if (origin !== undefined || lease !== undefined) {
      const bundle = readReaderBundle();
      if (bundle === undefined) {
        return undefined;
      }
      const minted = nonces?.mint({
        ...(origin === undefined ? {} : { origin }),
        ...(lease === undefined ? {} : { session: lease.session }),
      }).nonce;
      // ponytail: a pool with no minter (an embedder, the e2e specs) keeps the old rule for a
      // loopback lease. Both daemon entry points pass the bridge's minter.
      const token = minted ?? (origin === undefined ? reader.token : undefined);
      return zeroInstallScriptFor(bundle, {
        url: reader.url,
        ...(token === undefined ? {} : { token }),
        ...(lease === undefined ? {} : { session: lease.session }),
        ...(lease?.project === undefined ? {} : { projectId: lease.project }),
      });
    }
    if (script === undefined) {
      const bundle = readReaderBundle();
      script = bundle === undefined ? null : zeroInstallScriptFor(bundle, reader);
    }
    return script ?? undefined;
  };
}

/**
 * The reader for a `--drive` tab: it connects under `session`, with a credential minted for that
 * session. Minted on first use, because a page with its own SDK never asks for the reader. With no
 * minter it carries no credential: it never falls back to the pairing token.
 */
export function driveReaderLoader(
  reader: InjectedConnect,
  session: string,
  nonces?: Pick<NonceMinter, 'mint'>,
): () => string | undefined {
  let script: string | null | undefined;
  return () => {
    if (script === undefined) {
      const bundle = readReaderBundle();
      const token = nonces?.mint({ session }).nonce;
      script =
        bundle === undefined
          ? null
          : zeroInstallScriptFor(bundle, {
              url: reader.url,
              session,
              ...(token === undefined ? {} : { token }),
            });
    }
    return script ?? undefined;
  };
}

/** The pool's release hook that ends the credential `zeroInstallLoader` minted for the lease. */
export function revokeLeaseCredential(
  nonces: Pick<SessionNonces, 'revoke'> | undefined,
): (leaseId: string) => void {
  return (leaseId) => nonces?.revoke(leaseId);
}

/**
 * The daemon's rule for a leased tab that moves to another origin (`followNavigation` on the bridge).
 *
 * A leased page can follow a link off its first origin (`example.com` to `www.iana.org`). The reader
 * in the new document dials the bridge under the lease id, from an origin the bridge does not admit.
 * The bridge then asks this rule, after its token or nonce check.
 *
 * The rule allows the move only when the pool's own page for that lease is on the new origin now.
 * The pool reads that from the browser, so a page cannot claim it. A session that is not a lease, or
 * a page on an origin the lease is not on, is refused.
 */
export function leaseFollowPolicy(
  leasePageUrl: (sessionId: string) => string | undefined,
): (request: { sessionId: string; to: string }) => boolean {
  return ({ sessionId, to }) => {
    const at = leasePageUrl(sessionId);
    return at !== undefined && URL.canParse(at) && new URL(at).origin === to;
  };
}

/**
 * Resolve the CDP endpoint URL when no launched `driveUrl` takes precedence. Shared by
 * `resolveRealInput` and `createBrowserPool` so both follow the same rule.
 */
export function resolveCdpUrl(
  options: Pick<StartOptions, 'driveUrl' | 'cdpUrl'>,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (options.driveUrl !== undefined && options.driveUrl.length > 0) {
    return undefined;
  }
  const raw = options.cdpUrl ?? env[ReticleEnv.CDP_URL];
  const trimmed = raw?.trim();
  return trimmed === undefined || 0 === trimmed.length ? undefined : trimmed;
}

export function createBrowserPool(
  headless: boolean,
  reader: InjectedConnect,
  onPageError?: (leaseId: string, error: PooledPageError) => void,
  onLeaseClosed?: (leaseId: string) => void,
  nonces?: Pick<SessionNonces, 'mint' | 'revoke'>,
  onDialog?: BrowserPoolOptions['onDialog'],
  onDownload?: BrowserPoolOptions['onDownload'],
  cdpUrl?: string,
): BrowserPool {
  const maxContexts = resolveMaxContexts(process.env[ReticleEnv.MAX_CONTEXTS], cpus().length);
  const genSessionId = (): string =>
    `lease-${
      'function' === typeof globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID()
        : String(Date.now())
    }`;
  const trimmedCdpUrl = cdpUrl?.trim();
  const activeCdpUrl =
    trimmedCdpUrl !== undefined && trimmedCdpUrl.length > 0 ? trimmedCdpUrl : undefined;
  const launcher =
    activeCdpUrl === undefined
      ? playwrightLauncher({ headless })
      : playwrightLauncher({ headless: false, cdpUrl: activeCdpUrl });
  const launchHeaded =
    activeCdpUrl === undefined ? playwrightLauncher({ headless: false }) : launcher;
  return new BrowserPool(launcher, {
    maxContexts,
    genSessionId,
    zeroInstallScript: zeroInstallLoader(reader, nonces),
    // The reader dials this origin; a lease off loopback adds it to the page CSP (#2016).
    daemonOrigin: new URL(reader.url).origin,
    launchHeaded,
    ...(onPageError === undefined ? {} : { onPageError }),
    onLeaseClosed: (leaseId) => {
      revokeLeaseCredential(nonces)(leaseId);
      onLeaseClosed?.(leaseId);
    },
    ...(onDialog === undefined ? {} : { onDialog }),
    ...(onDownload === undefined ? {} : { onDownload }),
  });
}

/**
 * Journal the uncaught page errors the pool hears into the session that connects for that lease.
 *
 * The pool sees every throw its pages make from before the first navigation; the SDK only exists
 * afterwards. Without this wiring an import-time crash — a blank page with no error text anywhere
 * (#1966) — was invisible to the agent driving it. Returns the journal so the pool's sink can be
 * handed over; the bridge hook is registered here.
 */
export function attachPageErrorJournal(bridge: Bridge): PageErrorJournal {
  const journal = makePageErrorJournal({
    resolveSession: (leaseId) => {
      // Same resolution the lease tool uses: the lease id, or the id of a session whose URL
      // carries the lease marker — an app that registered under its own name still reaches its lease.
      const id = resolveLeasedSessionId(bridge.sessions, leaseId);
      if (id === undefined) {
        return undefined;
      }
      const session = bridge.sessions.get(id);
      return session === undefined ? undefined : session;
    },
    noteDownload,
  });
  bridge.attachSessionCreate((session) => journal.onSessionCreate(session));
  // Telemetry names the realm of each session: a page, the computer or a terminal.
  bridge.attachSessionCreate(countRealmOf);
  // The daemon runs for days; both of the journal's maps are keyed by things that end, so both
  // endings are hooked. The bridge's end hook is additive — the durable journal's teardown runs too.
  bridge.attachSessionEnd((session) => {
    forgetZeroInstall(session.id);
    journal.onSessionEnd(session.id);
    return Promise.resolve();
  });
  return journal;
}

/**
 * Route CDP-authoritative network detail onto the driven session's journal.
 *
 * The page and the SDK session share an origin, so a NET_DETAIL is pushed to the matching connected
 * session. Shared by both entry points: `startDaemon` previously omitted it entirely, so on the path
 * users actually take, CDP network detail was collected and then dropped on the floor.
 */
export function makeNetworkDetailRouter(bridge: Bridge, driveUrl: string | undefined) {
  const driveOrigin = originOf(driveUrl ?? '');
  return ({ requestedUrl, ...detail }: NetworkDetail): void => {
    // Route by the DOCUMENT that issued the request, not by the request's own origin.
    //
    // Matching the request's origin only works for same-origin calls. An app on one origin calling an
    // API on another — most API calls — produced a detail matching no session, and it was dropped
    // without a trace. The drive-URL fallback papered over it on the launched path and did nothing on
    // the CDP-attach path, where driveUrl is undefined and the fallback compares against ''.
    const pageOrigin = originOf(detail.pageUrl ?? '');
    const requestOrigin = originOf(detail.url);
    for (const session of bridge.sessions.all()) {
      const origin = originOf(session.url);
      // originOf returns `string | undefined`, NEVER '' — so the old `!== ''` guards were dead, and a
      // bare `origin === requestOrigin` matched `undefined === undefined` when BOTH the session URL and
      // the detail URL were unparseable. That routed a NET_DETAIL (with its response headers, incl.
      // set-cookie) onto an unrelated session. Require a DEFINED origin; undefined operands then simply
      // fail to match any of the three candidates.
      const matches =
        origin !== undefined &&
        (origin === pageOrigin || origin === requestOrigin || origin === driveOrigin);
      if (matches) {
        session.pushEvent({
          t: 0,
          type: EventType.NET_DETAIL,
          sessionId: session.id,
          data: { ...detail },
        });
        // The page only knows the URL before the redirect, so the event alone cannot close it (#2649).
        if (requestedUrl !== undefined) {
          noteDownload(session, requestedUrl);
        }
      }
    }
  };
}

/**
 * Resolve the drive/real-input provider from options — shared by start and startDaemon so the
 * precedence (driveUrl launch+own → CDP attach → none) and the storageState/injectConnect plumbing
 * live in ONE place. `onNavigateError` is the entrypoint's own cleanup (close the bridge/shared server)
 * so a failed launch never leaks a WS port. A past divergence between the two paths let daemon mode
 * run with a different setup — this removes that risk.
 */
export async function resolveRealInput(
  options: StartOptions,
  onNavigateError: () => Promise<void>,
  onNetworkDetail?: (detail: NetworkDetail) => void,
  /** Where a driven page with no SDK connects the zero-install reader. Absent: it gets none. */
  reader?: InjectedConnect,
  /** Mints the drive reader's credential. Absent: the reader carries none. */
  nonces?: Pick<SessionNonces, 'mint' | 'revoke'>,
): Promise<{ realInput?: RealInputProvider; owned?: { dispose: () => Promise<void> } }> {
  const driveUrl = options.driveUrl;
  if (driveUrl !== undefined && driveUrl.length > 0) {
    const headless = options.headless ?? true;
    // The one place that knows. Everything downstream reads it rather than re-deriving it, and a
    // daemon that launches nothing keeps the default (ATTACHED) rather than guessing.
    setBrowserMode(headless ? BrowserMode.HEADLESS : BrowserMode.HEADED);
    const injectConnect = options.injectConnect;
    const storageState = options.storageState;
    // The driven tab runs its reader in every later document, also on a third-party site it goes
    // to. So the reader names a session of its own and carries a credential for that one session,
    // never the pairing token. The bridge admits it only under that id. It ends with the drive.
    const driveSession = `drive-${randomUUID()}`;
    const zeroInstallScript =
      reader === undefined ? undefined : driveReaderLoader(reader, driveSession, nonces);
    const factory =
      options.realInputFactory ??
      ((opts, script) =>
        new LaunchedRealInputProvider({
          driveUrl: opts.driveUrl,
          headless: opts.headless,
          ...(injectConnect !== undefined ? { injectConnect } : {}),
          ...(storageState !== undefined ? { storageState } : {}),
          ...(onNetworkDetail !== undefined ? { onNetworkDetail } : {}),
          ...(script === undefined ? {} : { zeroInstallScript: script }),
        }));
    const launched = factory({ driveUrl, headless }, zeroInstallScript);
    try {
      await launched.navigate();
    } catch (error) {
      await onNavigateError(); // no leaked WS port on a failed start
      throw error;
    }
    const owned = {
      dispose: (): Promise<void> => {
        nonces?.revoke(driveSession);
        return launched.dispose();
      },
    };
    return { realInput: launched, owned };
  }
  const cdpUrl = resolveCdpUrl(options);
  if (cdpUrl !== undefined) {
    // Same network sink as the launched path. Whether Reticle opened the browser or attached to one
    // someone else opened has no bearing on whether it can read that browser's network.
    const cdp = new CdpRealInputProvider({
      cdpUrl,
      ...(onNetworkDetail !== undefined ? { onNetworkDetail } : {}),
    });
    return { realInput: cdp, owned: cdp };
  }
  return {};
}

/**
 * The SDK-upgrade sentence for the package.json of the project the page announced, evaluated at
 * each HELLO so a just-edited manifest is what we name. The daemon's cwd only when that project's
 * directory is unknown, and the framework-neutral sensor when that is not an app either (#1135).
 */
export function sdkFixForProject(projectId?: string): string {
  return sdkFixForDirectory(SERVER_VERSION, projectDirectoryFor(projectId) ?? process.cwd());
}

/**
 * Resolve a session's artifact root, from everything this machine knows about where projects live.
 *
 * Built once per daemon and closed over by every tool call. The two sources are read lazily and
 * cheaply on each call rather than snapshotted at startup: `init` can run in another terminal while
 * this daemon is up, and a resolution that used a startup snapshot would keep answering with a map
 * from before the project the agent is now driving existed.
 */
/**
 * Every `.reticle` root on this machine that sync should consider: the sources the artifact resolver
 * uses, plus every root a lease claimed in this process.
 *
 * Read on every call rather than snapshotted, for the same reason: `reticle link` can run in
 * another terminal while this daemon is up, and a startup snapshot would keep that repo silent
 * until somebody restarted a process they have no reason to suspect.
 *
 * Returns directories that MIGHT be linked; the caller resolves each and skips the ones that are
 * not. Deciding that here would mean reading every cloud.json on every tick.
 */
export function knownProjectRoots(): string[] {
  const directories = knownProjectCandidates().map((c) => c.directory);
  // A page served from a git worktree writes its runs into that worktree's copy of the project.
  const twins = directories
    .flatMap(worktreeTwins)
    .filter((d) => existsSync(join(d, ReticleDir.ROOT)));
  return [
    ...new Set([
      ...[...directories, ...twins].map((d) => join(d, ReticleDir.ROOT)),
      // A lease opened with `root` writes there; without this, that work is never sent.
      ...claimedArtifactRoots(),
    ]),
  ];
}

/** This project's platform credential (stored, else the env key), as the env the platform readers take. */
export const platformEnvFor = (root: string | undefined) =>
  platformEnvPort(
    createNodeFileSystem(),
    root ?? join(process.cwd(), ReticleDir.ROOT),
    homedir(),
    process.env,
  );
export const loadHarnessConfig = async (root: string) =>
  fetchPlatformConfig(await platformEnvFor(root)());

/**
 * One HUD and one pointer for a run, never two.
 *
 * An agent that drove a page and a desktop app in one task showed the page's HUD and pointer and
 * the screen's HUD and pointer at once. The control panel is on the screen, over every page, so it
 * is the one that stays: while a panel reads the run (a joined desktop app's panel on macOS, or
 * `reticle-computer --panel`), every page stands down (its HUD, pointer and glow go), and when the
 * last panel goes, the pages show theirs again. With no panel (Windows, Linux), pages keep theirs.
 *
 * This is for every page on the machine, also the page of another project or agent: the desktop
 * HUD is the one log of the machine while computer use is live. So no page loses its controls,
 * Pause, Resume and End on the desktop HUD act on every page that stood down.
 *
 * A page is told with `session_config { elsewhere }`. A page on an older SDK ignores the field and
 * keeps its HUD, which is the old behaviour, not a failure.
 */

/** A session of a peer (the computer, a terminal), told by its hello. A page's url can be `app://`. */
function isDesktop(session: { adapters: readonly string[] }): boolean {
  return isPeerHello(session.adapters);
}

type Owned = Pick<Session, 'id' | 'url' | 'adapters' | 'command' | 'onEvent' | 'applyHumanControl'>;

/** The controls of the desktop HUD that act on the pages it stands for. */
const RELAYED_CONTROLS: ReadonlySet<string> = new Set([
  HumanControlKind.PAUSE,
  HumanControlKind.RESUME,
  HumanControlKind.END,
]);

/** A control panel that shows the run (`reticle panel`): while one reads, the pages stand down. */
export interface PanelPresence {
  connected(): boolean;
  onChange(listener: (connected: boolean) => void): void;
}

export function attachHudOwner(
  bridge: Pick<Bridge, 'attachSessionCreate' | 'attachSessionEnd'> & {
    sessions: { all(): Iterable<Owned> };
  },
  panel?: PanelPresence,
): void {
  /** What each page was told last: it is told again only when that changes. */
  const told = new Map<string, boolean>();
  // `created` is the session the bridge is creating: it is not in the list yet.
  const settle = (created?: Owned): void => {
    const all = [...bridge.sessions.all()];
    if (created !== undefined && !all.some((s) => s.id === created.id)) {
      all.push(created);
    }
    // Only a panel on the screen shows the run. A joined desktop app shows one on macOS, and it reads
    // the stream as a panel; on Windows and Linux it shows none, and the pages keep their HUD.
    const elsewhere = true === panel?.connected();
    for (const session of all) {
      if (isDesktop(session) || told.get(session.id) === elsewhere) {
        continue;
      }
      // A page that was never told has its HUD: only a change is said.
      if (!told.has(session.id) && !elsewhere) {
        told.set(session.id, false);
        continue;
      }
      told.set(session.id, elsewhere);
      void session
        .command(ReticleCommand.SESSION_CONFIG, { [HUD_ELSEWHERE_ARG]: elsewhere })
        .catch(() => undefined);
    }
  };
  // The pages stood down, so the desktop HUD's Pause, Resume and End are the only ones the person
  // has for them: each is given to every page that stood down. "Done" is an answer to the agent
  // on the desktop, and it stays there.
  const relay = (from: Owned, event: { type: string; data: unknown }): void => {
    const control = HumanControlDataSchema.safeParse(event.data);
    if (EventType.HUMAN_CONTROL !== event.type || !control.success) {
      return;
    }
    // An answer on the panel to an ask made in another session goes to the session that asked:
    // the agent reads that session's inbox, not the panel's (ask-owners.ts).
    if (answerOwnAsk(control.data)) {
      return;
    }
    if (HumanControlKind.ANSWER === control.data.kind && control.data.askId !== undefined) {
      const owner = askOwner(control.data.askId);
      if (owner !== undefined && owner !== from.id) {
        [...bridge.sessions.all()].find((s) => s.id === owner)?.applyHumanControl(control.data);
      }
      return;
    }
    if (!RELAYED_CONTROLS.has(control.data.kind)) {
      return;
    }
    for (const page of bridge.sessions.all()) {
      if (true === told.get(page.id)) {
        page.applyHumanControl(control.data);
      }
    }
  };
  bridge.attachSessionCreate((session) => {
    if (isDesktop(session)) {
      session.onEvent((event) => relay(session, event));
    }
    settle(session);
  });
  bridge.attachSessionEnd((session) => {
    told.delete(session.id);
    settle();
    return Promise.resolve();
  });
  panel?.onChange(() => settle());
}
