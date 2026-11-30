import { RETICLE_SESSION_STORAGE_KEY, RETICLE_URL_PARAM } from '@reticlehq/core';
import type { PooledPage } from './pool-contract.js';

interface LeaseMarkerArg {
  session: string;
  project?: string | undefined;
  targetOrigin: string;
  sessionParam: string;
  projectParam: string;
  sessionStorageKey: string;
}

interface W {
  top: unknown;
  location: URL;
  history: { replaceState(...a: unknown[]): void };
  sessionStorage: { getItem(k: string): string | null; setItem(k: string, v: string): void };
}

/**
 * Init script preserving the lease id across redirects and full navigations, so the SDK registers
 * under the lease id. It runs only in pages of the lease's own browser context, so a person's tab
 * at the same URL never carries the marker and is never adopted. It writes only in the top frame,
 * only on the lease's own target origin (never an identity provider's or any third party's URL),
 * and the pool installs it only when the navigated URL's marker matches this lease's id. Must stay
 * self-contained: Playwright serialises the function source into the page.
 *
 * It writes the lease id to the tab session store before page scripts run (#2026). A value the tab
 * holds already stays: a reload holds the lease id, and a different value is one the SDK stored
 * for an explicit `connect({ session })`. When the store already holds a non-empty id or the write
 * succeeds, the URL stays untouched so an SSR page hydrates against the URL the server rendered
 * (#2299). Only when storage is blocked does it fall back to `history.replaceState`.
 */
export function stampLeaseMarker(arg: LeaseMarkerArg): void {
  const win = (globalThis as unknown as { window?: W }).window;
  if (win === undefined || win.top !== win || win.location.origin !== arg.targetOrigin) {
    return;
  }
  let stored = false;
  try {
    const current = win.sessionStorage.getItem(arg.sessionStorageKey);
    if (null === current || 0 === current.length) {
      win.sessionStorage.setItem(arg.sessionStorageKey, arg.session);
    }
    stored = true;
  } catch {
    // A page with storage blocked still gets the URL marker below.
  }
  if (stored) {
    return;
  }
  try {
    const url = new URL(win.location.href);
    if (url.searchParams.has(arg.sessionParam)) {
      return;
    }
    url.searchParams.set(arg.sessionParam, arg.session);
    if (arg.project !== undefined && !url.searchParams.has(arg.projectParam)) {
      url.searchParams.set(arg.projectParam, arg.project);
    }
    win.history.replaceState(null, '', url.toString());
  } catch {
    return;
  }
}

export async function installLeaseMarker(
  page: PooledPage,
  leaseId: string,
  targetOrigin: string | undefined,
  project: string | undefined,
): Promise<void> {
  if (page.addInitScript === undefined || targetOrigin === undefined) {
    return;
  }
  await page.addInitScript(stampLeaseMarker, {
    session: leaseId,
    project,
    targetOrigin,
    sessionParam: RETICLE_URL_PARAM.SESSION,
    projectParam: RETICLE_URL_PARAM.PROJECT,
    sessionStorageKey: RETICLE_SESSION_STORAGE_KEY,
  });
}

export function leaseMarkerOf(
  url: string,
): { session: string; project: string | undefined } | undefined {
  try {
    const params = new URL(url).searchParams;
    const session = params.get(RETICLE_URL_PARAM.SESSION) ?? '';
    const project = params.get(RETICLE_URL_PARAM.PROJECT) ?? '';
    return '' === session ? undefined : { session, project: '' === project ? undefined : project };
  } catch {
    return undefined;
  }
}
