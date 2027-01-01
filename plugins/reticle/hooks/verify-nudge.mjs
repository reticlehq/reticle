/**
 * Stop: when the agent changed UI source and no check came after the change, ask it one time to
 * prove the change in the running app before it reports done.
 *
 * The MCP instructions say the same thing, and an agent that was not asked to verify does not act
 * on them. A Stop hook's answer reaches the agent as feedback on its turn, so it does.
 *
 * It asks one time in a session, and never two times in one stop. `RETICLE_VERIFY_NUDGE=0` turns it
 * off. The first step it names is the lease, which changes no file and needs no `init`.
 *
 * Never fails the stop: any error, or any doubt about the session, prints nothing and exits 0.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const OFF = ['0', 'off', 'false', 'no'];
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit'];
// ponytail: a file extension stands for "UI source". A `.ts` or `.js` file that renders UI is not
// counted; widen the list if the hook stays silent on real UI changes.
const UI_SOURCE = /\.(tsx|jsx|vue|svelte|astro|html|css|scss)$/;
const VERDICT_TOOL = /reticle_(act_and_wait|assert|act|verify|flow_replay)$/;
const RUN_TOOL = /reticle_run$/;
const COMMENT = /\{\s*\/\*[\s\S]*?\*\/\s*\}|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|\/\/[^\n]*/g;
const SESSIONS_KEPT = 200;
const STATE_DIR = process.env['RETICLE_STATE_DIR'] ?? join(homedir(), '.reticle');
const NUDGED_FILE = join(STATE_DIR, 'plugin-verify-nudged.json');
const LEASE_CALL =
  'reticle_run { tool: "reticle_lease", args: { action: "acquire", url: "<the app\'s URL>" } }';
// ponytail: the hook does not look for a dev server; the last sentence lets the agent say there is
// none. Add a port check only if agents start a second server to satisfy this message.
const ASK =
  'You changed UI source in this session and did not check it in the running app. Before you ' +
  `report done, prove the change with Reticle. No wiring is needed: \`${LEASE_CALL}\` opens the ` +
  "running app in Reticle's own browser and changes no file. Then prove the change with " +
  '`reticle_act_and_wait` or `reticle_assert`. If no dev server runs, tell the user that the ' +
  'change is not verified, and stop.';

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** The text with no comment and no white space. One pass can leave a comment; this repeats. */
function withoutComments(text) {
  let rest = String(text ?? '');
  for (let before = ''; before !== rest;) {
    before = rest;
    rest = rest.replace(COMMENT, '');
  }
  return rest.replace(/\s+/g, '');
}

/** An edit of a UI source file that changes more than a comment. */
function changesUi(call) {
  if (!EDIT_TOOLS.includes(call.name)) {
    return false;
  }
  const input = call.input ?? {};
  if (!UI_SOURCE.test(String(input.file_path ?? ''))) {
    return false;
  }
  if ('Edit' !== call.name) {
    return true;
  }
  return withoutComments(input.old_string) !== withoutComments(input.new_string);
}

function givesVerdict(call) {
  const name = String(call.name ?? '');
  if (VERDICT_TOOL.test(name)) {
    return true;
  }
  return RUN_TOOL.test(name) && VERDICT_TOOL.test(String(call.input?.tool ?? ''));
}

/** True when the last UI change in the transcript has no verdict call after it. */
function uncheckedChange(transcriptPath) {
  let unchecked = false;
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    if (!line.includes('tool_use')) {
      continue;
    }
    const content = readLine(line)?.message?.content;
    for (const call of Array.isArray(content) ? content : []) {
      if ('tool_use' !== call?.type) {
        continue;
      }
      if (changesUi(call)) {
        unchecked = true;
      } else if (givesVerdict(call)) {
        unchecked = false;
      }
    }
  }
  return unchecked;
}

function readLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function main() {
  if (OFF.includes(String(process.env['RETICLE_VERIFY_NUDGE'] ?? '').toLowerCase())) {
    return;
  }
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (true === input.stop_hook_active || 'string' !== typeof input.transcript_path) {
    return;
  }
  const session = String(input.session_id ?? '');
  const nudged = readJson(NUDGED_FILE);
  const seen = Array.isArray(nudged) ? nudged : [];
  if (seen.includes(session) || !uncheckedChange(input.transcript_path)) {
    return;
  }
  process.stdout.write(JSON.stringify({ decision: 'block', reason: ASK }));

  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(NUDGED_FILE, JSON.stringify([...seen, session].slice(-SESSIONS_KEPT)));
}

try {
  main();
} catch {
  // A nudge is never worth a broken stop.
}
