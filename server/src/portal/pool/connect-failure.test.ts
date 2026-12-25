/**
 * Connect module load failure detection (#1241).
 *
 * When an app's generated Reticle connect module (`/@reticle-connect`, `src/reticle-dev.ts`, or
 * framework equivalent) fails to import or throws at load time, the SDK never starts. The pool
 * already listens to the leased page before `goto`, so capturing that failure here lets
 * `reticle_lease` name the failed module URL instead of falling through to a generic message.
 */
import { describe, expect, it } from 'vitest';
import {
  BrowserPool,
  type Launcher,
  type PooledPage,
  type PooledPageError,
} from './browser-pool.js';
import {
  clearConnectFailure,
  connectFailureFromConsole,
  connectFailureFromPageError,
  connectFailureOf,
  isConnectModuleUrl,
  recordConnectFailure,
} from './connect-failure.js';
import {
  watchDocumentNavigations,
  type DocumentNavDownload,
  type DocumentNavPage,
  type DocumentNavRequest,
  type DocumentNavResponse,
} from './playwright-launcher.js';

describe('isConnectModuleUrl', () => {
  it.each([
    'http://localhost:5173/@reticle-connect',
    'http://127.0.0.1:5173/playground/@reticle-connect?t=1234',
    'http://localhost:5173/src/reticle-dev.ts',
    'http://localhost:5173/src/reticle-dev.ts?t=99',
    'http://localhost:3000/app/reticle-dev.tsx',
    'http://localhost:3000/src/reticle-dev.js',
    'http://localhost:3000/src/reticle-connect.tsx',
    'http://localhost:3000/public/reticle-connect.js',
    'http://localhost:3000/plugins/reticle.client.ts',
    'https://dev.example.com/src/reticle-dev.ts',
  ])('matches Reticle connect module URL: %s', (url) => {
    expect(isConnectModuleUrl(url)).toBe(true);
  });

  it.each([
    'http://localhost:5173/src/main.tsx',
    'http://localhost:5173/reticle-inject.js',
    'http://localhost:5173/src/reticle-dev.ts.map',
    'http://localhost:5173/api/reticle-connect-status',
    'http://localhost:5173/',
    '/@reticle-connect',
    'file:///src/reticle-dev.ts',
    '',
    'not a url',
  ])('ignores unrelated or non-http URL: %s', (url) => {
    expect(isConnectModuleUrl(url)).toBe(false);
  });
});

describe('connectFailureFromConsole', () => {
  it('detects an HTTP 500 resource failure when locationUrl names the connect module', () => {
    const failure = connectFailureFromConsole(
      'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
      'http://127.0.0.1:5173/@reticle-connect',
    );
    expect(failure).toEqual({
      url: 'http://127.0.0.1:5173/@reticle-connect',
      detail:
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
    });
  });

  it('detects an HTTP 404 resource failure on src/reticle-dev.ts', () => {
    const failure = connectFailureFromConsole(
      'Failed to load resource: the server responded with a status of 404 (Not Found)',
      'http://127.0.0.1:5173/src/reticle-dev.ts',
    );
    expect(failure).toEqual({
      url: 'http://127.0.0.1:5173/src/reticle-dev.ts',
      detail: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
    });
  });

  it('detects a dynamic import failure naming the connect module in console text', () => {
    const failure = connectFailureFromConsole(
      'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/reticle-dev.ts',
    );
    expect(failure).toEqual({
      url: 'http://127.0.0.1:5173/src/reticle-dev.ts',
      detail:
        'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/reticle-dev.ts',
    });
  });

  it('redacts URL credentials and sensitive query params in console failures', () => {
    const secretUrl = 'http://user:pw@dev.local:5173/src/reticle-dev.ts?token=abc';
    const failure = connectFailureFromConsole(
      `Failed to fetch dynamically imported module: ${secretUrl}`,
      secretUrl,
    );
    expect(failure).toBeDefined();
    expect(failure?.url).not.toContain('user');
    expect(failure?.url).not.toContain('pw');
    expect(failure?.url).not.toContain('abc');
    expect(failure?.url).toContain('/src/reticle-dev.ts');
    expect(failure?.detail).not.toContain('user');
    expect(failure?.detail).not.toContain('pw');
    expect(failure?.detail).not.toContain('abc');
  });

  it('ignores normal console output coming from the connect module', () => {
    expect(
      connectFailureFromConsole('[reticle] connected', 'http://127.0.0.1:5173/src/reticle-dev.ts'),
    ).toBeUndefined();
  });

  it('ignores failed loads of unrelated app modules', () => {
    expect(
      connectFailureFromConsole(
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
        'http://127.0.0.1:5173/src/App.tsx',
      ),
    ).toBeUndefined();
  });
});

describe('connectFailureFromPageError', () => {
  it('detects a dynamic import rejection naming the connect module in message', () => {
    const failure = connectFailureFromPageError({
      message:
        'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/reticle-dev.ts',
      stack: '',
    });
    expect(failure).toEqual({
      url: 'http://127.0.0.1:5173/src/reticle-dev.ts',
      detail:
        'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/reticle-dev.ts',
    });
  });

  it('detects a synchronous throw whose top stack frame is in the connect module', () => {
    const failure = connectFailureFromPageError({
      message: 'bad connect init',
      stack:
        'Error: bad connect init\n    at http://127.0.0.1:5173/src/reticle-dev.js:1:7\n    at http://127.0.0.1:5173/src/main.ts:3:1',
    });
    expect(failure).toEqual({
      url: 'http://127.0.0.1:5173/src/reticle-dev.js',
      detail: 'bad connect init',
    });
  });

  it('ignores app errors whose call chain only passes through the connect module below the top frame', () => {
    expect(
      connectFailureFromPageError({
        message: 'Cannot read properties of undefined',
        stack:
          'TypeError: Cannot read properties of undefined\n' +
          '    at render (http://127.0.0.1:5173/src/App.tsx:42:5)\n' +
          '    at onUpdate (http://127.0.0.1:5173/src/reticle-dev.ts:18:3)',
      }),
    ).toBeUndefined();
  });

  it('redacts URL credentials and sensitive query params in pageerror failures', () => {
    const failure = connectFailureFromPageError({
      message:
        'Failed to fetch dynamically imported module: http://user:pw@dev.local:5173/src/reticle-dev.ts?token=abc',
      stack: '',
    });
    expect(failure).toBeDefined();
    expect(failure?.url).not.toContain('user');
    expect(failure?.url).not.toContain('pw');
    expect(failure?.url).not.toContain('abc');
    expect(failure?.detail).not.toContain('user');
    expect(failure?.detail).not.toContain('pw');
    expect(failure?.detail).not.toContain('abc');
  });

  it('ignores uncaught exceptions from unrelated app code', () => {
    expect(
      connectFailureFromPageError({
        message: 'Cannot read properties of undefined',
        stack: 'TypeError: Cannot read\n    at http://127.0.0.1:5173/src/App.tsx:42:5',
      }),
    ).toBeUndefined();
  });
});

// Rule 11: `detail` keeps one line of the message, so the failure says when there was more.
describe('a connect failure whose message was shortened', () => {
  const url = 'http://127.0.0.1:5173/src/reticle-dev.ts';
  const firstLine = `Failed to fetch dynamically imported module: ${url}`;

  it('connectFailureFromConsole reports detailTruncated when it drops later lines', () => {
    expect(connectFailureFromConsole(`${firstLine}\n    at async boot`)).toEqual({
      url,
      detail: firstLine,
      detailTruncated: true,
    });
  });

  it('connectFailureFromPageError reports detailTruncated when it drops later lines', () => {
    expect(connectFailureFromPageError({ message: `${firstLine}\nCaused by: a 500` })).toEqual({
      url,
      detail: firstLine,
      detailTruncated: true,
    });
  });

  it('does not report detailTruncated when only blank space follows the first line', () => {
    expect(connectFailureFromConsole(`${firstLine}\n  \n`)).toEqual({ url, detail: firstLine });
    expect(connectFailureFromPageError({ message: `${firstLine}\n` })).toEqual({
      url,
      detail: firstLine,
    });
  });
});

describe('connect failure store lifecycle', () => {
  it('keeps the first failure per lease and drops it when cleared', () => {
    const leaseId = 'store-test-lease-1';
    clearConnectFailure(leaseId);
    recordConnectFailure(
      leaseId,
      connectFailureFromConsole(
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
        'http://127.0.0.1:5173/src/reticle-dev.ts',
      ),
    );
    recordConnectFailure(
      leaseId,
      connectFailureFromPageError({
        message:
          'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/reticle-dev.ts',
      }),
    );
    expect(connectFailureOf(leaseId)).toEqual({
      url: 'http://127.0.0.1:5173/src/reticle-dev.ts',
      detail:
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
    });
    clearConnectFailure(leaseId);
    expect(connectFailureOf(leaseId)).toBeUndefined();
  });
});

describe('BrowserPool connect module failure tracking (#1241)', () => {
  interface PageEvents {
    console: (text: string, locationUrl?: string) => void;
    pageError: (error: PooledPageError) => void;
    navigated: () => void;
    documentNavigated: () => void;
  }

  function launcherWithEvents(onGoto: (emit: PageEvents) => void): {
    launch: Launcher;
    emit: PageEvents;
  } {
    const consoleHandlers: Array<(text: string, locationUrl?: string) => void> = [];
    const pageErrorHandlers: Array<(error: PooledPageError) => void> = [];
    const navigatedHandlers: Array<() => void> = [];
    const documentNavigatedHandlers: Array<() => void> = [];
    const emit: PageEvents = {
      console: (text, locationUrl) => {
        for (const handler of consoleHandlers) {
          handler(text, locationUrl);
        }
      },
      pageError: (error) => {
        for (const handler of pageErrorHandlers) {
          handler(error);
        }
      },
      navigated: () => {
        for (const handler of navigatedHandlers) {
          handler();
        }
      },
      documentNavigated: () => {
        for (const handler of documentNavigatedHandlers) {
          handler();
        }
      },
    };
    const page: PooledPage = {
      goto: () => {
        emit.documentNavigated();
        emit.navigated();
        onGoto(emit);
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
      onCrash: () => undefined,
      onConsole: (handler) => {
        consoleHandlers.push(handler);
      },
      onPageError: (handler) => {
        pageErrorHandlers.push(handler);
      },
      onNavigated: (handler) => {
        navigatedHandlers.push(handler);
      },
      onDocumentNavigated: (handler) => {
        documentNavigatedHandlers.push(handler);
      },
    };
    return {
      emit,
      launch: () =>
        Promise.resolve({
          newContext: () =>
            Promise.resolve({
              newPage: () => Promise.resolve(page),
              close: () => Promise.resolve(),
            }),
          close: () => Promise.resolve(),
          onDisconnected: () => undefined,
          isConnected: () => true,
        }),
    };
  }

  it('records a connect module console failure during goto and clears it on release', async () => {
    const { launch } = launcherWithEvents((emit) => {
      emit.console(
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
        'http://127.0.0.1:5173/@reticle-connect',
      );
    });
    const pool = new BrowserPool(launch, {
      maxContexts: 2,
      genSessionId: () => 'cf-console-lease',
    });

    const lease = await pool.acquire('http://127.0.0.1:5173/');
    expect(connectFailureOf(lease.sessionId)).toEqual({
      url: 'http://127.0.0.1:5173/@reticle-connect',
      detail:
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
    });

    await lease.release();
    expect(connectFailureOf(lease.sessionId)).toBeUndefined();
  });

  it('keeps a recorded failure on same-document navigation and clears it on a new document', async () => {
    const { launch, emit } = launcherWithEvents((events) => {
      events.console(
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
        'http://127.0.0.1:5173/src/reticle-dev.ts',
      );
    });
    const pool = new BrowserPool(launch, {
      maxContexts: 2,
      genSessionId: () => 'cf-reload-lease',
    });

    const lease = await pool.acquire('http://127.0.0.1:5173/');
    expect(connectFailureOf(lease.sessionId)?.url).toBe('http://127.0.0.1:5173/src/reticle-dev.ts');

    // Same-document navigation (replaceState / pushState / hashchange) must NOT clear the failure.
    emit.navigated();
    expect(connectFailureOf(lease.sessionId)?.url).toBe('http://127.0.0.1:5173/src/reticle-dev.ts');

    // New-document commit (Vite dep-optimizer reload, HMR full reload, `location.reload()`) clears.
    emit.documentNavigated();
    expect(connectFailureOf(lease.sessionId)).toBeUndefined();

    await lease.release();
  });

  it('records a connect module pageerror during goto and clears it before gotoLease', async () => {
    let failNext = true;
    const { launch } = launcherWithEvents((emit) => {
      if (failNext) {
        emit.pageError({
          message:
            'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/reticle-dev.ts',
        });
      }
    });
    const pool = new BrowserPool(launch, {
      maxContexts: 2,
      genSessionId: () => 'cf-pageerror-lease',
    });

    const lease = await pool.acquire('http://127.0.0.1:5173/');
    expect(connectFailureOf(lease.sessionId)?.url).toBe('http://127.0.0.1:5173/src/reticle-dev.ts');

    failNext = false;
    await pool.gotoLease(lease.sessionId, 'http://127.0.0.1:5173/fixed');
    expect(connectFailureOf(lease.sessionId)).toBeUndefined();

    await lease.release();
  });
});

describe('watchDocumentNavigations (#1241)', () => {
  function fakeNavPage() {
    const main = { id: 'main' };
    const subframe = { id: 'sub' };
    const responseListeners: Array<(res: DocumentNavResponse) => void> = [];
    const downloadListeners: Array<(dl: DocumentNavDownload) => void> = [];
    const frameListeners: Array<(frame: unknown) => void> = [];
    const page: DocumentNavPage = {
      mainFrame: () => main,
      on(event: string, listener: (...args: never[]) => void) {
        if ('response' === event) {
          responseListeners.push(listener as (res: DocumentNavResponse) => void);
        } else if ('download' === event) {
          downloadListeners.push(listener as (dl: DocumentNavDownload) => void);
        } else if ('framenavigated' === event) {
          frameListeners.push(listener as (frame: unknown) => void);
        }
      },
    };
    const emitResponse = (
      opts: {
        url?: string;
        status?: number;
        headers?: Record<string, string>;
        nav?: boolean;
        frame?: unknown;
        throwOnFrame?: boolean;
      } = {},
    ) => {
      const req: DocumentNavRequest = {
        isNavigationRequest: () => opts.nav ?? true,
        frame: () => {
          if (true === opts.throwOnFrame) {
            throw new Error('Frame for this navigation request is not available');
          }
          return opts.frame ?? main;
        },
        url: () => opts.url ?? 'http://localhost:5173/',
      };
      const res: DocumentNavResponse = {
        request: () => req,
        status: () => opts.status ?? 200,
        headers: () => opts.headers ?? {},
      };
      for (const listener of responseListeners) {
        listener(res);
      }
    };
    const emitDownload = (url: string) => {
      for (const listener of downloadListeners) {
        listener({ url: () => url });
      }
    };
    const emitFrameNavigated = (frame: unknown = main) => {
      for (const listener of frameListeners) {
        listener(frame);
      }
    };
    return { page, main, subframe, emitResponse, emitDownload, emitFrameNavigated };
  }

  it('fires on a real main-frame document commit (200 and 304) and ignores same-document events', () => {
    const { page, emitResponse, emitFrameNavigated } = fakeNavPage();
    let count = 0;
    watchDocumentNavigations(page, () => {
      count += 1;
    });

    // Initial document commit (200)
    emitResponse({ status: 200 });
    emitFrameNavigated();
    expect(count).toBe(1);

    // Same-document replaceState / pushState / hashchange emits framenavigated with no response
    emitFrameNavigated();
    emitFrameNavigated();
    expect(count).toBe(1);

    // Cached reload (304) still commits a new document
    emitResponse({ status: 304 });
    emitFrameNavigated();
    expect(count).toBe(2);
  });

  it('ignores 204/205, attachment and octet-stream downloads, redirects, subframes, and frame() throws', () => {
    const { page, subframe, emitResponse, emitDownload, emitFrameNavigated } = fakeNavPage();
    let count = 0;
    watchDocumentNavigations(page, () => {
      count += 1;
    });

    // 204 / 205 followed by a same-document replaceState
    emitResponse({ status: 204, url: 'http://localhost:5173/204' });
    emitResponse({ status: 205, url: 'http://localhost:5173/205' });
    emitFrameNavigated();
    expect(count).toBe(0);

    // Attachment download followed by replaceState
    emitResponse({
      status: 200,
      url: 'http://localhost:5173/file.csv',
      headers: { 'content-disposition': 'attachment; filename="file.csv"' },
    });
    emitFrameNavigated();
    expect(count).toBe(0);

    // Non-attachment download (application/octet-stream) cancelled by download event
    emitResponse({ status: 200, url: 'http://localhost:5173/blob.bin' });
    emitDownload('http://localhost:5173/blob.bin');
    emitFrameNavigated();
    expect(count).toBe(0);

    // Subframe navigation, subresource response, and request.frame() throwing
    emitResponse({ frame: subframe });
    emitResponse({ nav: false });
    emitResponse({ throwOnFrame: true });
    emitFrameNavigated();
    expect(count).toBe(0);

    // 302 redirect followed by 200 destination fires once at commit
    emitResponse({ status: 302, url: 'http://localhost:5173/old' });
    emitFrameNavigated();
    expect(count).toBe(0);
    emitResponse({ status: 200, url: 'http://localhost:5173/new' });
    emitFrameNavigated();
    expect(count).toBe(1);
  });
});
