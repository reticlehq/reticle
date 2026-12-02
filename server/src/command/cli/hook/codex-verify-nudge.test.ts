/**
 * Asked for (4.0): the verify nudge in Codex, as Claude Code has it in the plugin. An agent that
 * changed UI and did not check it is asked one time, at Stop, to prove the change in the running
 * app. The records are the shapes of a real Codex 0.160 rollout: `item_completed` with a
 * `FileChange` (path -> unified diff or content) or a `McpToolCall` (tool, arguments).
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexVerifyNudge } from './codex-verify-nudge.js';
import { toolHookAck } from './hook-fast.js';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';

const line = (item: Record<string, unknown>): string =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } });
const edit = (path: string, diff: string): string =>
  line({ type: 'FileChange', changes: { [path]: { type: 'update', unified_diff: diff } } });
const created = (path: string): string =>
  line({ type: 'FileChange', changes: { [path]: { type: 'add', content: '<b/>' } } });
const call = (tool: string, args: Record<string, unknown> = {}): string =>
  line({ type: 'McpToolCall', server: 'reticle', tool, arguments: args });
const stop = (over: Record<string, unknown> = {}) => ({
  hook_event_name: 'Stop',
  session_id: 's1',
  transcript_path: '/t.jsonl',
  ...over,
});
const UI_DIFF = '@@ -1 +1 @@\n-<b>Pay</b>\n+<b>Pay now</b>\n';

describe('codexVerifyNudge: ask once when UI changed and nothing checked it', () => {
  it('asks after a UI edit with no verdict after it', () => {
    const t = [edit('/app/src/Pay.tsx', UI_DIFF)].join('\n');
    const answer = codexVerifyNudge(stop(), t, []);
    expect(answer?.decision).toBe('block');
    expect(answer?.reason).toContain('reticle_act_and_wait');
  });

  it('asks after a new UI file too', () => {
    expect(codexVerifyNudge(stop(), created('/app/src/New.vue'), [])?.decision).toBe('block');
  });

  it('is quiet when a verdict came after the edit, also one sent through reticle_run', () => {
    const direct = [edit('/a/B.tsx', UI_DIFF), call('reticle_assert')].join('\n');
    const run = [
      edit('/a/B.tsx', UI_DIFF),
      call('reticle_run', { tool: 'reticle_act_and_wait', args: {} }),
    ].join('\n');
    expect(codexVerifyNudge(stop(), direct, [])).toBeUndefined();
    expect(codexVerifyNudge(stop(), run, [])).toBeUndefined();
  });

  it('asks again when the UI changed after the last verdict', () => {
    const t = [edit('/a/B.tsx', UI_DIFF), call('reticle_verify'), edit('/a/C.css', UI_DIFF)];
    expect(codexVerifyNudge(stop(), t.join('\n'), [])?.decision).toBe('block');
  });

  it('is quiet for a look (not a verdict), a non-UI file, or a comment-only edit', () => {
    expect(
      codexVerifyNudge(stop(), [edit('/a/B.tsx', UI_DIFF), call('reticle_look')].join('\n'), []),
    ).toMatchObject({ decision: 'block' });
    expect(codexVerifyNudge(stop(), edit('/a/server.go', UI_DIFF), [])).toBeUndefined();
    const comment = '@@ -1 +1 @@\n-{/* old */}\n+{/* new note */}\n';
    expect(codexVerifyNudge(stop(), edit('/a/B.tsx', comment), [])).toBeUndefined();
  });

  it('asks one time per session, never inside its own stop, and never when turned off', () => {
    const t = edit('/a/B.tsx', UI_DIFF);
    expect(codexVerifyNudge(stop(), t, ['s1'])).toBeUndefined();
    expect(codexVerifyNudge(stop({ stop_hook_active: true }), t, [])).toBeUndefined();
    expect(codexVerifyNudge(stop(), t, [], { RETICLE_VERIFY_NUDGE: '0' })).toBeUndefined();
    expect(codexVerifyNudge({ hook_event_name: 'PostToolUse' }, t, [])).toBeUndefined();
  });

  it('reads past a line that is not JSON', () => {
    expect(codexVerifyNudge(stop(), `nope\n${edit('/a/B.tsx', UI_DIFF)}`, [])?.decision).toBe(
      'block',
    );
  });
});

describe('toolHookAck: Codex Stop gives the nudge, then {} for the rest of the session', () => {
  it('asks one time, and remembers it in the state folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-nudge-'));
    const transcript = join(dir, 'rollout.jsonl');
    writeFileSync(transcript, edit('/a/B.tsx', UI_DIFF));
    const raw = JSON.stringify(stop({ transcript_path: transcript }));
    const env = { RETICLE_STATE_DIR: dir };
    expect(JSON.parse(toolHookAck('codex', raw, env))).toMatchObject({ decision: 'block' });
    expect(toolHookAck('codex', raw, env)).toBe('{}\n');
    removeTempDirSync(dir);
  });
});
