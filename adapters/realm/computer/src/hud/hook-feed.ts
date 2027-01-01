/**
 * The daemon's hook stream, followed for the control panel: every realm's steps, verdicts, asks,
 * plans and turns reach the one panel on this screen (`@reticlehq/core/hooks`, HOOK_STREAM_PATH).
 *
 * The realm reads it here, in Node, with the pairing token, and passes each payload to the panel's
 * window as a line. The window never holds the token and makes no request of its own.
 */
import http from 'node:http';
import {
  HOOK_STREAM_PANEL_PARAM,
  HOOK_STREAM_PATH,
  PANEL_CONTROL_PATH,
} from '@reticlehq/core/hooks';

/** Wait before the next try when the daemon is gone: it restarts when the next tool call comes. */
const RETRY_MS = 2000;
const DATA = 'data: ';

/**
 * The stream's address from the bridge's: `ws://127.0.0.1:4400/reticle` ->
 * `http://127.0.0.1:4400/events?panel=1`. It reads as a panel, so the pages show only the pointer.
 */
export function hookStreamUrl(bridgeUrl: string): string {
  const url = new URL(bridgeUrl);
  url.protocol = 'wss:' === url.protocol ? 'https:' : 'http:';
  url.pathname = HOOK_STREAM_PATH;
  url.search = '';
  url.searchParams.set(HOOK_STREAM_PANEL_PARAM, '1');
  return url.toString();
}

/** The JSON payloads in a chunk of server-sent events, and the part of a line still to come. */
export function readEvents(rest: string, chunk: string): { payloads: unknown[]; rest: string } {
  const lines = (rest + chunk).split('\n');
  const tail = lines.pop() ?? '';
  const payloads: unknown[] = [];
  for (const line of lines) {
    if (!line.startsWith(DATA)) {
      continue;
    }
    try {
      payloads.push(JSON.parse(line.slice(DATA.length)));
    } catch {
      // not a payload: nothing to show
    }
  }
  return { payloads, rest: tail };
}

/** Follow the stream until `stop`: each payload to `onPayload`, again after the daemon comes back. */
export function followHookStream(
  bridgeUrl: string,
  token: string | undefined,
  onPayload: (payload: unknown) => void,
): () => void {
  let stopped = false;
  let request: http.ClientRequest | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = (): void => {
    if (!stopped) {
      timer = setTimeout(open, RETRY_MS);
      timer.unref();
    }
  };
  const open = (): void => {
    const headers: http.OutgoingHttpHeaders =
      token === undefined ? {} : { authorization: `Bearer ${token}` };
    request = http.get(hookStreamUrl(bridgeUrl), { headers }, (res) => {
      if (200 !== res.statusCode) {
        res.resume();
        again();
        return;
      }
      res.setEncoding('utf8');
      let rest = '';
      res.on('data', (chunk: string) => {
        const read = readEvents(rest, chunk);
        rest = read.rest;
        read.payloads.forEach(onPayload);
      });
      res.on('end', again);
    });
    request.on('error', again);
  };
  open();
  return () => {
    stopped = true;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    request?.destroy();
  };
}

/** Give a control from the panel to the daemon (`PANEL_CONTROL_PATH`). Best effort. */
export function sendPanelControl(
  bridgeUrl: string,
  token: string | undefined,
  control: unknown,
  sessionId?: string,
): Promise<boolean> {
  const url = new URL(hookStreamUrl(bridgeUrl));
  url.pathname = PANEL_CONTROL_PATH;
  url.search = '';
  // No session: the daemon finds an answer's session by its askId, and refuses anything else.
  const body = JSON.stringify(sessionId === undefined ? { control } : { control, sessionId });
  return new Promise((resolve) => {
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
      },
      (res) => {
        res.resume();
        resolve(200 === res.statusCode);
      },
    );
    req.on('error', () => resolve(false));
    req.end(body);
  });
}
