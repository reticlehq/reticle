/**
 * The hook bus over HTTP: every event Reticle says, as server-sent events, for the control panel and
 * for anything else that reads them. An adapter, like the in-process listener and the command
 * runner; the bus stays the mechanism (hook-bus.ts).
 *
 * It keeps the last events, so a panel opened in the middle of a run sees the run, then streams
 * the new ones. It follows the bus's one rule: writing to a slow or gone reader never slows a
 * verification, because a write is a buffered socket write and a reader that closed is dropped.
 */
import type http from 'node:http';
import { HOOK_STREAM_BACKLOG, type HookPayload } from '@reticlehq/core/hooks';
import { onHook } from './hook-bus.js';

/** A comment line now and then, so a proxy or the OS does not close a quiet stream. */
const KEEP_ALIVE_MS = 15_000;

export interface HookStream {
  /** Serve one reader until it goes. */
  serve(req: http.IncomingMessage, res: http.ServerResponse): void;
  /** The events kept for a new reader, oldest first. */
  backlog(): readonly HookPayload[];
  stop(): void;
}

const line = (payload: HookPayload): string => `data: ${JSON.stringify(payload)}\n\n`;

export function startHookStream(): HookStream {
  const kept: HookPayload[] = [];
  const readers = new Set<http.ServerResponse>();
  const off = onHook(undefined, (payload) => {
    kept.push(payload);
    if (kept.length > HOOK_STREAM_BACKLOG) {
      kept.shift();
    }
    for (const res of readers) {
      res.write(line(payload));
    }
  });
  const ping = setInterval(() => {
    for (const res of readers) {
      res.write(': keep-alive\n\n');
    }
  }, KEEP_ALIVE_MS);
  ping.unref();
  return {
    serve(req, res) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      for (const payload of kept) {
        res.write(line(payload));
      }
      readers.add(res);
      req.on('close', () => readers.delete(res));
    },
    backlog: () => [...kept],
    stop() {
      off();
      clearInterval(ping);
      for (const res of readers) {
        res.end();
      }
      readers.clear();
    },
  };
}
