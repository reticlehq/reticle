// Smoke check of the panel shell (reticle-panel) on the machine it runs on: Windows, Linux (under
// Xvfb in CI), or macOS. It proves the whole loop the realm depends on, with no person:
//   1. the window and the page load, and the panel mounts (RETICLE_PANEL_DEBUG reports it);
//   2. a line in on stdin reaches the page, and the page answers on stdout (a move -> `pointer`).
// Usage: node smoke.mjs <path to reticle-panel>. Exit 0 = both held.
import { spawn } from 'node:child_process';

const bin = process.argv[2];
const TIMEOUT_MS = 30_000;
const child = spawn(bin, [], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, RETICLE_PANEL_DEBUG: '1' },
});
const seen = { mounted: false, pointer: false };
let rest = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop() ?? '';
  for (const line of lines) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.debug && 'object' === message.debug.native && true === message.debug.cap) {
      seen.mounted = true;
      // Now the page is ready: a move must come back as the pointer's place.
      child.stdin.write(`${JSON.stringify({ t: 'move', x: 300, y: 200, ms: 0 })}\n`);
    }
    if (Array.isArray(message.pointer)) {
      seen.pointer = true;
    }
    if (seen.mounted && seen.pointer) {
      console.log('panel smoke: the page mounted, and a line went in and came back out');
      child.kill();
      process.exit(0);
    }
  }
});
child.stdin.write(`${JSON.stringify({ t: 'app', name: 'Smoke' })}\n`);
setTimeout(() => {
  console.error(`panel smoke FAILED: ${JSON.stringify(seen)}`);
  child.kill();
  process.exit(1);
}, TIMEOUT_MS).unref();
