/**
 * Install every page observer, guarded.
 *
 * THE RULE: one observer failing must never stop the others. Each install is wrapped, so the healthy
 * observers still run, the failure is reported over the bridge, and the caller gets a teardown list
 * of the same length. Built bare, a single `install*` that threw would take the whole `connect()`
 * down with it — and silently, because the SDK's own catch blocks swallow it.
 */
import { installDom } from './dom.js';
import { installStorage } from './storage.js';
import { installStoreState } from './state.js';
import { installFocus } from './focus.js';
import { installField } from './field.js';
import { installBlindSpots } from './blind-spots.js';
import { installDownload } from './download.js';
import { installContextOpen } from './context-open.js';
import { installFrameNetwork } from './frame-network.js';
import { installNetwork } from './network.js';
import { installIpc, ipcNetOverrides, isReticleOwnIpc } from './ipc.js';
import { installPerf } from './perf.js';
import { installRoute } from './route.js';
import { installNavigation } from './navigation.js';
import { installDeparture } from './departure.js';
import { installConsole } from './console.js';
import { installDialogs } from './dialogs.js';
import { installAnimation } from './animation.js';
import { installScroll } from './scroll.js';
import { installHealth } from './health.js';
import { installMedia } from './media.js';
import { installCanvas } from './canvas.js';
import { reportSdkFailure, SdkSite } from './sdk-failure.js';
import type { Emit, Teardown } from './types.js';

interface InstallOptions {
  captureBodies: boolean;
  captureErrorBodies?: boolean;
}

/** Run one install, reporting rather than throwing if it cannot start. */
function guard(emit: Emit, site: SdkSite, install: () => Teardown): Teardown {
  try {
    return install();
  } catch (error) {
    reportSdkFailure(emit, site, error);
    return () => {}; // nothing was installed, so there is nothing to tear down
  }
}

/**
 * Undo every install, guarded — the mirror of `guard()`, and for the same reason.
 *
 * This loop ran bare in `disconnect()`. One throwing disposer took every LATER one with it, so a
 * page the SDK had been told to leave kept `fetch`, XHR, `Storage.prototype.*`, `console` and the
 * native dialogs patched for the rest of its life, silently. A teardown that cannot finish is
 * strictly worse than one that never ran: the app keeps the wrapper and loses the observer.
 */
export function runTeardowns(emit: Emit, teardowns: readonly Teardown[]): void {
  for (const teardown of teardowns) {
    try {
      teardown();
    } catch (error) {
      reportSdkFailure(emit, SdkSite.TEARDOWN, error);
    }
  }
}

export function installAllObservers(emit: Emit, options: InstallOptions): Teardown[] {
  // Composition happens HERE, not inside the network observer: the network observer knows
  // nothing about desktop IPC, and the IPC observer knows nothing about fetch plumbing.
  const network = {
    captureBodies: options.captureBodies,
    ...(options.captureErrorBodies === undefined
      ? {}
      : { captureErrorBodies: options.captureErrorBodies }),
    reinterpret: ipcNetOverrides,
    // The SDK's own Tauri screenshot is a fetch like any other — skip it, or the observer
    // reports its own captures as the app's writes.
    ignore: isReticleOwnIpc,
  };
  return [
    guard(emit, SdkSite.NETWORK_OBSERVER, () => installNetwork(emit, network)),
    // Before the blind-spot sensor, so a frame patched here is never declared unpatched.
    guard(emit, SdkSite.NETWORK_OBSERVER, () => installFrameNetwork(emit, network)),
    // Desktop backends are reached over IPC, not HTTP — inert on a plain web page.
    guard(emit, SdkSite.IPC_OBSERVER, () =>
      installIpc(emit, { captureBodies: options.captureBodies }),
    ),
    guard(emit, SdkSite.ANIMATION_OBSERVER, () => installPerf(emit)),
    guard(emit, SdkSite.ROUTER_OBSERVER, () => installRoute(emit)),
    // The request that fetched THIS document, which no in-page patch could have seen: it was made
    // by the browser before this document, and therefore this SDK, existed. See installNavigation.
    guard(emit, SdkSite.NETWORK_OBSERVER, () => installNavigation(emit)),
    // Where the browser is about to GO, recorded before it goes — an OAuth handoff and a native
    // download both leave no other trace, because the SDK dies with the document. See
    // installDeparture.
    guard(emit, SdkSite.NETWORK_OBSERVER, () => installDeparture(emit)),
    guard(emit, SdkSite.CONSOLE_OBSERVER, () => installConsole(emit)),
    // A native dialog behind a driven click wedges the tab permanently — the main thread stops and
    // the SDK's own pump is on it, so nothing inside the session can recover. Answered, never
    // silently: see dialogs.ts.
    guard(emit, SdkSite.CONSOLE_OBSERVER, () => installDialogs(emit)),
    guard(emit, SdkSite.ANIMATION_OBSERVER, () => installAnimation(emit)),
    guard(emit, SdkSite.DOM_OBSERVER, () => installScroll(emit)),
    guard(emit, SdkSite.DOM_OBSERVER, () => installDom(emit)),
    guard(emit, SdkSite.STORE_ADAPTER, () => installStorage(emit)), // storage WRITES → STORAGE_CHANGE diffs (pull remains the fallback)
    guard(emit, SdkSite.STORE_ADAPTER, () => installStoreState(emit)), // subscribed-store mutations → STATE_CHANGE path diffs
    guard(emit, SdkSite.DOM_OBSERVER, () => installFocus(emit)), // element focus movement → FOCUS_CHANGE (focus-to-body = a regression)
    // Form values → FIELD_CHANGE. The DOM observer cannot see these: React sets the PROPERTY and
    // MutationObserver watches attributes, so `value` in its allowlist never fired. Redaction-aware
    // by construction — see field.ts.
    guard(emit, SdkSite.DOM_OBSERVER, () => installField(emit)),
    // Files the app PRODUCES — never cross the network, so no outside-the-page tool can see them.
    guard(emit, SdkSite.NETWORK_OBSERVER, () =>
      installDownload(emit, { capturePreview: options.captureBodies }),
    ),
    guard(emit, SdkSite.DOM_OBSERVER, () => installBlindSpots(emit)), // cross-origin iframes the SDK can't see → BLIND_SPOT (coverage: partial)
    guard(emit, SdkSite.HEALTH_OBSERVER, () => installHealth(emit)), // page visibility/focus health + heartbeat
    guard(emit, SdkSite.DOM_OBSERVER, () => installContextOpen(emit)), // window.open → CONTEXT_OPENED (the consequence may live in another context)
    // Media playback and canvas output: neither reaches the DOM. See media.ts and canvas.ts.
    guard(emit, SdkSite.DOM_OBSERVER, () => installMedia(emit)),
    guard(emit, SdkSite.DOM_OBSERVER, () => installCanvas(emit)),
  ];
}
