/**
 * Codex's Stop: when the agent changed UI source and no Reticle verdict came after the change, ask
 * it one time to prove the change in the running app before it reports done. The Claude Code
 * plugin does the same (`plugins/reticle/hooks/verify-nudge.mjs`), with the same rules.
 *
 * It reads the Codex rollout the Stop payload names (`transcript_path`): `item_completed` records
 * with a `FileChange` (path -> unified diff or content) or a `McpToolCall` (tool, arguments).
 *
 * Built-ins only: the hook fast path imports it, and pays for every import on every tool call.
 * Never throws: any doubt answers nothing.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OFF = new Set(['0', 'off', 'false', 'no']);
const NUDGE_ENV = 'RETICLE_VERIFY_NUDGE';
// ponytail: a file extension stands for "UI source", as in the plugin. Widen it if the nudge stays
// quiet on real UI changes.
const UI_SOURCE = /\.(tsx|jsx|vue|svelte|astro|html|css|scss)$/;
const VERDICT_TOOL = /reticle_(act_and_wait|assert|act|verify|flow_replay)$/;
const RUN_TOOL = /reticle_run$/;
const COMMENT = /\{\s*\/\*[\s\S]*?\*\/\s*\}|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|\/\/[^\n]*/g;
const ITEM_COMPLETED = 'item_completed';
const FILE_CHANGE = 'FileChange';
const MCP_TOOL_CALL = 'McpToolCall';
const STOP_EVENT = 'Stop';
const SESSIONS_KEPT = 200;
export const CODEX_NUDGED_FILE = 'codex-verify-nudged.json';
const LEASE_CALL =
  'reticle_run { tool: "reticle_lease", args: { action: "acquire", url: "<the app\'s URL>" } }';
export const CODEX_VERIFY_ASK =
  'You changed UI source in this session and did not check it in the running app. Before you ' +
  `report done, prove the change with Reticle. No wiring is needed: \`${LEASE_CALL}\` opens the ` +
  "running app in Reticle's own browser and changes no file. Then prove the change with " +
  '`reticle_act_and_wait` or `reticle_assert`. If no dev server runs, tell the user that the ' +
  'change is not verified, and stop.';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => 'object' === typeof v && v !== null;
const text = (v: unknown): string => ('string' === typeof v ? v : '');

function withoutComments(text: string): string {
  let rest = text;
  for (let before = ''; before !== rest;) {
    before = rest;
    rest = rest.replace(COMMENT, '');
  }
  return rest.replace(/\s+/g, '');
}

/** A diff whose removed and added lines differ in more than comments and white space. */
function diffChangesCode(diff: string): boolean {
  const removed: string[] = [];
  const added: string[] = [];
  for (const l of diff.split('\n')) {
    if (l.startsWith('---') || l.startsWith('+++')) {
      continue;
    }
    if (l.startsWith('-')) {
      removed.push(l.slice(1));
    } else if (l.startsWith('+')) {
      added.push(l.slice(1));
    }
  }
  return withoutComments(removed.join('\n')) !== withoutComments(added.join('\n'));
}

function changesUi(item: Json): boolean {
  const changes = item['changes'];
  if (!isObject(changes)) {
    return false;
  }
  return Object.entries(changes).some(([path, change]) => {
    if (!UI_SOURCE.test(path) || !isObject(change)) {
      return false;
    }
    const diff = change['unified_diff'];
    return 'string' === typeof diff ? diffChangesCode(diff) : true;
  });
}

function givesVerdict(item: Json): boolean {
  const tool = text(item['tool']);
  if (VERDICT_TOOL.test(tool)) {
    return true;
  }
  const args = item['arguments'];
  return RUN_TOOL.test(tool) && isObject(args) && VERDICT_TOOL.test(text(args['tool']));
}

/** True when the last UI change in the rollout has no verdict after it. */
function uncheckedChange(transcript: string): boolean {
  let unchecked = false;
  for (const line of transcript.split('\n')) {
    if (!line.includes(ITEM_COMPLETED)) {
      continue;
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const payload = isObject(record) ? record['payload'] : undefined;
    const item = isObject(payload) ? payload['item'] : undefined;
    if (!isObject(item) || ITEM_COMPLETED !== (payload as Json)['type']) {
      continue;
    }
    if (FILE_CHANGE === item['type'] && changesUi(item)) {
      unchecked = true;
    } else if (MCP_TOOL_CALL === item['type'] && givesVerdict(item)) {
      unchecked = false;
    }
  }
  return unchecked;
}

/** The Stop answer that asks for a check, or undefined. Pure. */
export function codexVerifyNudge(
  payload: unknown,
  transcript: string | undefined,
  nudged: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): { decision: 'block'; reason: string } | undefined {
  if (!isObject(payload) || STOP_EVENT !== payload['hook_event_name']) {
    return undefined;
  }
  if (OFF.has(String(env[NUDGE_ENV] ?? '').toLowerCase()) || true === payload['stop_hook_active']) {
    return undefined;
  }
  const session = text(payload['session_id']);
  if (nudged.includes(session) || transcript === undefined || !uncheckedChange(transcript)) {
    return undefined;
  }
  return { decision: 'block', reason: CODEX_VERIFY_ASK };
}

/** Codex's Stop answer with the files: the nudge once per session, else `{}`. Never throws. */
export function codexStopAnswer(
  raw: string,
  stateDir: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  try {
    const payload: unknown = JSON.parse(raw);
    const path = isObject(payload) ? payload['transcript_path'] : undefined;
    const transcript = 'string' === typeof path ? readFileSync(path, 'utf8') : undefined;
    const file = join(stateDir, CODEX_NUDGED_FILE);
    let seen: string[] = [];
    try {
      const read: unknown = JSON.parse(readFileSync(file, 'utf8'));
      seen = Array.isArray(read) ? read.map(String) : [];
    } catch {
      seen = [];
    }
    const answer = codexVerifyNudge(payload, transcript, seen, env);
    if (answer === undefined) {
      return '{}\n';
    }
    const session = text((payload as Json)['session_id']);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(file, JSON.stringify([...seen, session].slice(-SESSIONS_KEPT)));
    return `${JSON.stringify(answer)}\n`;
  } catch {
    return '{}\n';
  }
}
