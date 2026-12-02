import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { followHookStream, hookStreamUrl, readEvents, sendPanelControl } from './hook-feed.js';

describe('the hook stream, followed for the control panel', () => {
  it("is on the bridge's host and port", () => {
    expect(hookStreamUrl('ws://127.0.0.1:4400/reticle?x=1')).toBe(
      'http://127.0.0.1:4400/events?panel=1',
    );
    expect(hookStreamUrl('wss://box:9/reticle')).toBe('https://box:9/events?panel=1');
  });

  it('reads payloads across chunks, and skips comments and bad lines', () => {
    const a = readEvents('', 'data: {"event":"step"}\n\n: keep-alive\n\ndata: {"eve');
    expect(a.payloads).toEqual([{ event: 'step' }]);
    const b = readEvents(a.rest, 'nt":"turn"}\n\ndata: not json\n\n');
    expect(b.payloads).toEqual([{ event: 'turn' }]);
  });

  it('sends the pairing token, and hands over each payload', async () => {
    let auth: string | undefined;
    const server = http.createServer((req, res) => {
      auth = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"event":"verdict","verified":"yes"}\n\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const got: unknown[] = [];
    const stop = followHookStream(`ws://127.0.0.1:${String(port)}/reticle`, 'tok', (p) =>
      got.push(p),
    );
    await expect.poll(() => got.length).toBe(1);
    expect(got[0]).toEqual({ event: 'verdict', verified: 'yes' });
    expect(auth).toBe('Bearer tok');
    stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe('a control the panel named a session for', () => {
  it('is posted to the daemon with the session and the pairing token', async () => {
    let got: { auth: string | undefined; type: string | undefined; body: string } = {
      auth: undefined,
      type: undefined,
      body: '',
    };
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        got = { auth: req.headers.authorization, type: req.headers['content-type'], body };
        res.writeHead(200);
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const ok = await sendPanelControl(
      `ws://127.0.0.1:${String(port)}/reticle`,
      'tok',
      { kind: 'message', text: 'Use the EU card' },
      'tab-7',
    );
    expect(ok).toBe(true);
    expect(got.auth).toBe('Bearer tok');
    expect(got.type).toBe('application/json');
    expect(JSON.parse(got.body)).toEqual({
      control: { kind: 'message', text: 'Use the EU card' },
      sessionId: 'tab-7',
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
