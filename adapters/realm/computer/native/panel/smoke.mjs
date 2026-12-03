// Smoke check of the panel shell (reticle-panel) on the machine it runs on: Windows, Linux (under
// Xvfb in CI), or macOS. It proves the whole loop the realm depends on, with no person:
//   1. the window and the page load, and the panel mounts (RETICLE_PANEL_DEBUG reports it);
//   2. a line in on stdin reaches the page, and the page answers on stdout (a move -> `pointer`);
//   3. the window puts pixels on the screen. A window can exist, load its page and answer, and
//      still draw nothing: the shell did that on macOS. So the screen is captured before the
//      panel starts and after it mounts, and the two must differ. Debug mode tints the page red.
// Usage: node smoke.mjs <path to reticle-panel>. Exit 0 = all three held.
// Step 3 runs on Linux (ImageMagick, under Xvfb) and on Windows (System.Drawing).
// macOS runs reticle-hud, so the check does not run there.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'panel-smoke-'));
const PS_SHOT = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i=New-Object System.Drawing.Bitmap $b.Width,$b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)
$i.Save($args[0])`;
const PS_DIFF = `Add-Type -AssemblyName System.Drawing
$a=New-Object System.Drawing.Bitmap $args[0]; $b=New-Object System.Drawing.Bitmap $args[1]; $n=0
for($x=0;$x -lt $a.Width;$x+=8){for($y=0;$y -lt $a.Height;$y+=8){if($a.GetPixel($x,$y) -ne $b.GetPixel($x,$y)){$n++}}}
$n`;
// Each script goes in a file: -Command would join the arguments into the script's text.
const ps = (script, ...args) => {
  const file = join(dir, `${script === PS_SHOT ? 'shot' : 'diff'}.ps1`);
  writeFileSync(file, script);
  return execFileSync('powershell.exe', ['-NoProfile', '-File', file, ...args], {
    encoding: 'utf8',
  });
};
/** Capture the screen to a file. False where this check does not run. */
const shot = (file) => {
  if ('linux' === process.platform) {
    execFileSync('import', ['-window', 'root', file]);
    return true;
  }
  if ('win32' === process.platform) {
    ps(PS_SHOT, file);
    return true;
  }
  return false;
};
/** How many pixels differ between two captures (Windows: one in each 8 by 8 block). */
const changed = (a, b) => {
  if ('win32' === process.platform) {
    return Number(ps(PS_DIFF, a, b).trim());
  }
  // compare prints the count on stderr and exits 1 when the images differ.
  try {
    execFileSync('compare', ['-metric', 'AE', a, b, 'null:'], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return 0;
  } catch (error) {
    return Number(String(error.stderr).trim().split(/\s/)[0]);
  }
};
const before = join(dir, 'before.png');
const after = join(dir, 'after.png');
const pixels = shot(before);

const bin = process.argv[2];
const TIMEOUT_MS = 30_000;
const child = spawn(bin, [], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, RETICLE_PANEL_DEBUG: '1' },
});
const seen = { mounted: false, pointer: false, drawn: !pixels };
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
    if (message.debug) {
      // What the page reported: when it never mounts, this line is the only evidence in the log.
      console.log(`panel smoke: page says ${JSON.stringify(message.debug).slice(0, 400)}`);
    }
    if (message.debug && 'object' === message.debug.native && true === message.debug.cap) {
      seen.mounted = true;
      if (pixels) {
        shot(after);
        const n = changed(before, after);
        console.log(`panel smoke: ${n} pixels changed on the screen`);
        seen.drawn = n > 0;
      }
      // Now the page is ready: a move must come back as the pointer's place.
      child.stdin.write(`${JSON.stringify({ t: 'move', x: 300, y: 200, ms: 0 })}\n`);
    }
    if (Array.isArray(message.pointer)) {
      seen.pointer = true;
    }
    if (seen.mounted && seen.pointer && seen.drawn) {
      console.log('panel smoke: the page mounted and drew, and a line went in and came back out');
      child.kill();
      process.exit(0);
    }
  }
});
child.stdin.write(`${JSON.stringify({ t: 'app', name: 'Smoke' })}\n`);
setTimeout(() => {
  // What the screen shows when the page never answered: the debug page tints itself red, so the
  // picture says whether the window drew at all.
  if (pixels) {
    try {
      shot(join(dir, 'timeout.png'));
    } catch {
      // ponytail: no picture, the line below still says what failed.
    }
  }
  console.error(`panel smoke FAILED: ${JSON.stringify(seen)}`);
  child.kill();
  process.exit(1);
}, TIMEOUT_MS).unref();
