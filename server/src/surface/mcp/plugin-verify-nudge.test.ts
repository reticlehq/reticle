/**
 * The Claude Code plugin's Stop hook.
 *
 * An agent that changed UI source reported done and never checked the running app. The text in the
 * MCP instructions did not change that, because it does not carry the user's authority. A Stop hook
 * does: its answer reaches the agent as feedback on the turn. The hook asks once in a session, and
 * only when a UI change has no check after it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '@/machine/repo-root.js';

const HOOKS_DIR = join(REPO_ROOT, 'plugins', 'reticle', 'hooks');
const HOOK = join(HOOKS_DIR, 'verify-nudge.mjs');
const ACT_AND_WAIT = 'mcp__plugin_reticle_reticle__reticle_act_and_wait';
const RUN = 'mcp__reticle__reticle_run';

interface ToolUse {
  name: string;
  input: Record<string, unknown>;
}

const edit = (file: string, from: string, to: string): ToolUse => ({
  name: 'Edit',
  input: { file_path: file, old_string: from, new_string: to },
});
const UI_EDIT = edit('/app/src/App.tsx', 'count + 2', 'count + 1');
const CHECK: ToolUse = { name: ACT_AND_WAIT, input: { action: 'click' } };

function transcript(calls: ToolUse[]): string {
  const path = join(mkdtempSync(join(tmpdir(), 'reticle-verify-nudge-')), 'session.jsonl');
  const lines = calls.map((call) =>
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'toolu_1', ...call }] },
    }),
  );
  writeFileSync(path, lines.join('\n'));
  return path;
}

interface Run {
  calls?: ToolUse[];
  stopHookActive?: boolean;
  sessionId?: string;
  stateDir?: string;
  env?: Record<string, string>;
}

function runHook(run: Run): string {
  const out = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      session_id: run.sessionId ?? 'session-a',
      transcript_path: transcript(run.calls ?? [UI_EDIT]),
      stop_hook_active: run.stopHookActive ?? false,
    }),
    env: {
      ...process.env,
      RETICLE_STATE_DIR: run.stateDir ?? mkdtempSync(join(tmpdir(), 'reticle-verify-state-')),
      ...run.env,
    },
    encoding: 'utf8',
  });
  expect(out.status).toBe(0);
  return out.stdout;
}

describe('the plugin Stop hook', () => {
  it('asks for a check when UI source changed and nothing checked it', () => {
    const answer = JSON.parse(runHook({})) as { decision: string; reason: string };
    expect(answer.decision).toBe('block');
    expect(answer.reason).toContain('reticle_lease');
    expect(answer.reason).toContain('changes no file');
    expect(answer.reason).toMatch(/reticle_act_and_wait|reticle_assert/);
    expect(answer.reason).not.toContain('\n');
  });

  it('is silent when a check came after the change', () => {
    expect(runHook({ calls: [UI_EDIT, CHECK] })).toBe('');
    const throughRun: ToolUse = { name: RUN, input: { tool: 'reticle_assert', args: {} } };
    expect(runHook({ calls: [UI_EDIT, throughRun] })).toBe('');
  });

  it('asks when the change came after the last check', () => {
    expect(runHook({ calls: [UI_EDIT, CHECK, UI_EDIT] })).not.toBe('');
  });

  it('does not count a Reticle call that gives no verdict as a check', () => {
    const look: ToolUse = { name: 'mcp__reticle__reticle_look', input: { action: 'page' } };
    expect(runHook({ calls: [UI_EDIT, look] })).not.toBe('');
  });

  it('is silent for a file that is not UI source, and for an edit that changes only a comment', () => {
    expect(runHook({ calls: [edit('/app/README.md', 'a', 'b')] })).toBe('');
    expect(runHook({ calls: [edit('/app/server/db.ts', 'a', 'b')] })).toBe('');
    const comment = edit(
      '/app/src/App.tsx',
      'function App() {',
      '// The counter.\nfunction App() {',
    );
    expect(runHook({ calls: [comment] })).toBe('');
    const jsxComment = edit('/app/src/App.tsx', '<main>', '<main>\n  {/* the counter */}');
    expect(runHook({ calls: [jsxComment] })).toBe('');
    const html = edit('/app/src/App.vue', '<main>', '<main>\n  <!-- the counter -->');
    expect(runHook({ calls: [html] })).toBe('');
    // One pass removes the inner comment and leaves an outer one. The hook removes until none is left.
    const nested = edit('/app/src/App.vue', '<main>', '<main>\n  <!<!-- a -->-- b -->');
    expect(runHook({ calls: [nested] })).toBe('');
  });

  it('never asks two times in one stop, or two times in one session', () => {
    expect(runHook({ stopHookActive: true })).toBe('');
    const stateDir = mkdtempSync(join(tmpdir(), 'reticle-verify-state-'));
    expect(runHook({ stateDir })).not.toBe('');
    expect(runHook({ stateDir })).toBe('');
    expect(runHook({ stateDir, sessionId: 'session-b' })).not.toBe('');
  });

  it('has an off switch', () => {
    expect(runHook({ env: { RETICLE_VERIFY_NUDGE: '0' } })).toBe('');
  });

  it('never fails the stop', () => {
    const broken = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8' });
    expect(broken.status).toBe(0);
    expect(broken.stdout).toBe('');
    const noTranscript = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ session_id: 's', transcript_path: '/no/such/file' }),
      encoding: 'utf8',
    });
    expect(noTranscript.status).toBe(0);
    expect(noTranscript.stdout).toBe('');
  });

  it('is registered on Stop', () => {
    const config = JSON.parse(readFileSync(join(HOOKS_DIR, 'hooks.json'), 'utf8')) as {
      hooks: { Stop?: { hooks: { command: string }[] }[] };
    };
    const commands = (config.hooks.Stop ?? []).flatMap((entry) =>
      entry.hooks.map((h) => h.command),
    );
    expect(commands.some((command) => command.includes('verify-nudge.mjs'))).toBe(true);
  });
});
