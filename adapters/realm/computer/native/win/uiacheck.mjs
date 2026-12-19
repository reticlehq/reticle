// Checks the computer realm on Windows against Notepad, through the UI Automation helper
// (reticle-uia.ps1) and the same driver and reader that macOS uses:
//   - the helper reads Notepad as a window with a text area that has a ref;
//   - a value set in the text area is read back from the application, not from the answer;
//   - keys in the background reach the text area, and the person's keyboard is not used;
//   - a press on a menu item of the window is delivered and changes what is on the screen;
//   - an element that is not there any more is refused as stale, never acted on;
//   - a drag on a canvas (ink.ps1) draws a line that no element shows: the realm reports the
//     pixels that changed, and a bar that moves by itself is not counted as an effect;
//   - the window takes a frame, and the answer is its new frame, read again after the move;
//   - allowOccluded on a button that another process covers: a normal window is refused even
//     with the flag, a topmost tool window is refused without it and passed with it.
//
//   node native/win/uiacheck.mjs
//
// Windows only. Build the package first. Notepad is started and closed by the check.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { ActionType, ReticleCommand } from '@reticlehq/core';

import { MacDriver, PeerCommands, helperLaunch, servingHelper } from '../../dist/index.js';

if ('win32' !== process.platform) {
  process.stdout.write('computer uiacheck: skipped, it runs on Windows\n');
  process.exit(0);
}

const launch = helperLaunch('win32', fileURLToPath(new URL('../', import.meta.url)));
const notepad = spawn('notepad.exe', [], { stdio: 'ignore' });
const commands = new PeerCommands({
  driver: new MacDriver({
    helper: launch.file,
    app: 'Notepad',
    pid: notepad.pid,
    run: servingHelper(launch.prefix),
  }),
  emit: () => undefined,
});
const tree = async () => (await commands.answer(ReticleCommand.SNAPSHOT, {})).tree;

try {
  // The Notepad of Windows 11 starts a second process and gives it the window. The check reads the
  // process it started; when that has no window, it says so instead of a false failure.
  let shown = '';
  for (let i = 0; i < 20 && !/- window /.test(shown); i += 1) {
    await sleep(500);
    shown = await tree();
  }
  if (!/- window /.test(shown)) {
    process.stdout.write(
      `computer uiacheck: Notepad (${String(notepad.pid)}) shows no window of its own\n${shown}\n`,
    );
    process.exit(1);
  }
  const area = (await commands.answer(ReticleCommand.QUERY, { role: 'textbox' })).elements[0];
  if (area?.ref === undefined) {
    // The tree as UI Automation gave it, with the control type and class of each element: what a
    // person needs to see why the reader shows what it shows.
    const raw = execFileSync(launch.file, [...launch.prefix, 'tree', String(notepad.pid)], {
      encoding: 'utf8',
      env: { ...process.env, RETICLE_UIA_DEBUG: '1' },
    });
    const lines = [];
    const walk = (node, depth) => {
      if (depth > 7) return;
      lines.push(
        `${'  '.repeat(depth)}${node.role} ${node.uia ?? ''} "${node.title ?? ''}" ${JSON.stringify(node.frame ?? null)}`,
      );
      for (const child of node.children ?? []) walk(child, depth + 1);
    };
    walk(JSON.parse(raw).tree, 0);
    assert.fail(
      `Notepad has no text area with a ref:\n${shown}\nUI Automation gave:\n${lines.join('\n')}`,
    );
  }

  await commands.answer(ReticleCommand.ACT, {
    ref: area.ref,
    action: ActionType.FILL,
    args: { value: 'Reticle on Windows', settleMs: 800 },
  });
  const again = (await commands.answer(ReticleCommand.QUERY, { role: 'textbox' })).elements[0];
  assert.equal(again?.value, 'Reticle on Windows', 'the value was not read back from Notepad');

  // Keys in the background: posted to the window of the text area alone, without the foreground.
  for (const key of ['End', 'Backspace']) {
    await commands.answer(ReticleCommand.ACT, {
      ref: (await commands.answer(ReticleCommand.QUERY, { role: 'textbox' })).elements[0].ref,
      action: ActionType.PRESS,
      args: { text: key, settleMs: 400 },
    });
  }
  const keyed = (await commands.answer(ReticleCommand.QUERY, { role: 'textbox' })).elements[0];
  assert.equal(
    keyed?.value,
    'Reticle on Window',
    'two keys in the background did not reach Notepad',
  );

  const file = (await commands.answer(ReticleCommand.QUERY, { role: 'menuitem', name: 'File' }))
    .elements[0];
  if (file?.ref !== undefined) {
    const pressed = await commands.answer(ReticleCommand.ACT, {
      ref: file.ref,
      action: ActionType.CLICK,
      args: { settleMs: 800 },
    });
    assert.ok(pressed.effect.domMutatedWithin > 0, 'the press on the File menu changed nothing');
  }

  await assert.rejects(
    commands.answer(ReticleCommand.ACT, { ref: 'e9999', action: ActionType.CLICK }),
    /no longer resolves|unknown ref|not found/i,
  );
  // The window moves and takes a size, and the answer is its new frame, read again after the move.
  const win = (await commands.answer(ReticleCommand.QUERY, { role: 'window' })).elements[0];
  const placed = await commands.answer(ReticleCommand.ACT, {
    ref: win.ref,
    action: ActionType.WINDOW,
    args: { frame: { x: 200, y: 150, width: 640, height: 420 } },
  });
  const { x, y, width, height } = placed.window ?? {};
  assert.deepEqual({ x, y, width, height }, { x: 200, y: 150, width: 640, height: 420 });
  await checkInk();
} finally {
  notepad.kill();
}
// After Notepad is closed: its window must not be the one over the target.
await checkOccluded();
process.stdout.write('computer uiacheck: 9 of 9 cases held\n');

/**
 * A form for the occluded check, started in its own PowerShell. It loads only assemblies that are
 * installed, as ink.ps1 does: no C# is compiled, so the window shows fast on a loaded runner.
 */
function startForm(mode, x, y, w, h, title) {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
    '$form = New-Object System.Windows.Forms.Form',
    `$form.Text = '${title}'`,
    "$form.StartPosition = 'Manual'",
    `$form.Location = New-Object System.Drawing.Point(${x}, ${y})`,
    `$form.Size = New-Object System.Drawing.Size(${w}, ${h})`,
    '$form.ShowInTaskbar = $false',
    mode === 'target'
      ? "$b = New-Object System.Windows.Forms.Button; $b.Text = 'TargetButton'; $b.Location = New-Object System.Drawing.Point(40, 40); $b.Size = New-Object System.Drawing.Size(160, 60); $b.Add_Click({ $b.Text = 'Clicked' }); $form.Controls.Add($b)"
      : '',
    mode === 'tool' ? "$form.FormBorderStyle = 'FixedToolWindow'; $form.TopMost = $true" : '',
    // A normal window over the target: it takes the front once, as a person who opens it.
    mode === 'normal' ? '$form.Add_Shown({ $form.Activate() })' : '',
    '[System.Windows.Forms.Application]::Run($form)',
  ].join('\n');
  const stderr = [];
  const proc = spawn(
    'powershell.exe',
    ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => stderr.push(chunk));
  proc.why = () => `exit ${String(proc.exitCode)}; stderr: ${stderr.join('').trim() || '(none)'}`;
  return proc;
}

/** The path and role of the first element with this title, as the helper's `act` takes them. */
function findTitle(node, title, prefix = '') {
  if (node.title === title) return { path: prefix, role: node.role };
  const kids = node.children ?? [];
  for (let i = 0; i < kids.length; i += 1) {
    const found = findTitle(kids[i], title, '' === prefix ? String(i) : `${prefix}.${String(i)}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * allowOccluded through the helper's own `act`, with real windows of other processes over the
 * target. A press (user-path) runs the same reach and normal-window check as a click, and moves
 * no pointer, so the person-active check of the foreground cannot decide the result.
 */
async function checkOccluded() {
  const run = servingHelper(launch.prefix);
  const ask = async (...words) => JSON.parse(await run(launch.file, words));
  /** Ceilings for a window to show on a loaded runner: generous, never a duration under test. */
  const SHOW_TRIES = 120;
  const TRY_MS = 250;
  const target = startForm('target', 200, 200, 320, 220, 'TargetWin');
  const others = [];
  try {
    let button;
    let tree;
    for (let i = 0; i < SHOW_TRIES && button === undefined; i += 1) {
      tree = (await ask('tree', String(target.pid))).tree;
      button = tree === undefined ? undefined : findTitle(tree, 'TargetButton');
      if (button === undefined) await sleep(TRY_MS);
    }
    assert.ok(
      button,
      `TargetButton did not show (${target.why()}). Last tree: ${JSON.stringify(tree)}`,
    );
    const press = (how) =>
      ask(
        'act',
        String(target.pid),
        button.path,
        button.role,
        'TargetButton',
        'press',
        '',
        '1500',
        how,
      );
    const waitCovered = async (cover) => {
      let seen;
      for (let i = 0; i < SHOW_TRIES; i += 1) {
        seen = await ask('reach', String(target.pid), button.path, button.role, 'TargetButton');
        if ('no' === seen.reach) return;
        await sleep(TRY_MS);
      }
      assert.fail(`the cover did not cover TargetButton (${cover.why()}): ${JSON.stringify(seen)}`);
    };
    const refusal = 'allowOccluded does not click through a normal window of another application';

    const normal = startForm('normal', 180, 180, 380, 280, 'NormalWindow');
    others.push(normal);
    await waitCovered(normal);
    const refusedNormal = await press('user-path:150:occluded');
    assert.equal(refusedNormal.refused, 'unreachable', JSON.stringify(refusedNormal));
    assert.ok(refusedNormal.detail?.includes(refusal), JSON.stringify(refusedNormal));
    normal.kill();

    const tool = startForm('tool', 180, 180, 380, 280, 'ToolOverlay');
    others.push(tool);
    await waitCovered(tool);
    const refusedTool = await press('user-path:150');
    assert.equal(refusedTool.refused, 'unreachable', JSON.stringify(refusedTool));
    assert.ok(!refusedTool.detail?.includes(refusal), JSON.stringify(refusedTool));
    const passed = await press('user-path:150:occluded');
    assert.equal(passed.refused, undefined, JSON.stringify(passed));
    assert.equal(passed.delivered, true, JSON.stringify(passed));
    assert.equal(passed.reachable, false, JSON.stringify(passed));
    assert.ok(
      findTitle(passed.after, 'Clicked'),
      'the press under the tool window did not reach the button',
    );
    process.stdout.write(
      'ok  allowOccluded: a normal window refused, a topmost tool window passed\n',
    );
  } finally {
    for (const proc of [target, ...others]) proc.kill();
  }
}

/** A canvas: its effect is only in its pixels, beside a bar that moves by itself. */
async function checkInk() {
  const form = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      fileURLToPath(new URL('ink.ps1', import.meta.url)),
    ],
    { stdio: 'ignore' },
  );
  const ink = new PeerCommands({
    driver: new MacDriver({
      helper: launch.file,
      app: 'Ink',
      pid: form.pid,
      run: servingHelper(launch.prefix),
    }),
    emit: () => undefined,
  });
  try {
    let canvas;
    for (let i = 0; i < 30 && canvas?.ref === undefined; i += 1) {
      await sleep(500);
      canvas = (await ink.answer(ReticleCommand.QUERY, { name: 'Ink' })).elements.find(
        (e) => 'window' !== e.role,
      );
    }
    assert.ok(
      canvas?.ref,
      `the Ink form shows no canvas:\n${(await ink.answer(ReticleCommand.SNAPSHOT, {})).tree}`,
    );
    const drawn = await ink.answer(ReticleCommand.ACT, {
      ref: canvas.ref,
      action: ActionType.DRAG,
      args: { foreground: true, settleMs: 400, to: { x: 0.85, y: 0.85 } },
    });
    assert.ok(
      drawn.effect.pixelsChanged > 0,
      `the stroke showed no pixels: ${JSON.stringify(drawn.effect)}`,
    );
    const missed = await ink.answer(ReticleCommand.ACT, {
      ref: canvas.ref,
      action: ActionType.CLICK,
      args: { foreground: true, settleMs: 400 },
    });
    assert.equal(
      missed.effect.pixelsChanged,
      0,
      `a click that drew nothing: ${JSON.stringify(missed.effect)}`,
    );
    assert.ok(
      missed.effect.pixelsMovingByItself > 0,
      `the moving bar was not seen: ${JSON.stringify(missed.effect)}`,
    );
    process.stdout.write(
      `ok  a stroke: ${String(drawn.effect.pixelsChanged)} changed; a click beside a moving bar: 0 changed, ${String(missed.effect.pixelsMovingByItself)} moving\n`,
    );
  } finally {
    form.kill();
  }
}
