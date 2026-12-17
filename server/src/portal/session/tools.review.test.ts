import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { WebSocket } from 'ws';
import {
  EventType,
  RETICLE_PROTOCOL_VERSION,
  MarkAnchorStrategy,
  MarkStatus,
  ReticleDir,
  MessageKind,
  type HelloMessage,
  type HumanMarkData,
  type ReticleEvent,
} from '@reticlehq/core';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';
import { Session } from './session.js';
import { noteKey } from './human/notes-ledger.js';
import { type SessionManager } from './session-manager.js';
import { LIVE_CONTROL_TOOLS } from './live-control-tools.js';
import { ReticleTool } from '@reticlehq/core';
import type { ToolDeps } from '@/surface/tools/tools.js';

const HELLO: HelloMessage = {
  kind: MessageKind.HELLO,
  protocolVersion: RETICLE_PROTOCOL_VERSION,
  sessionId: 'demo',
  url: 'http://localhost/checkout',
  title: 'Demo',
  adapters: [],
  hasCapabilities: false,
};

const fakeSocket = { send: (): void => {} } as unknown as WebSocket;

function markEvent(data: Partial<HumanMarkData> = {}): ReticleEvent {
  const mark: HumanMarkData = {
    note: 'Submit button is misaligned',
    anchor: 'component:Submit@src/Checkout.tsx:42',
    strategy: MarkAnchorStrategy.COMPONENT,
    label: 'Submit button',
    source: { file: 'src/Checkout.tsx', line: 42 },
    route: '/checkout',
    ...data,
  };
  return { type: EventType.HUMAN_MARK, data: mark } as unknown as ReticleEvent;
}

function depsFor(session: Session): ToolDeps {
  const sessions: Partial<SessionManager> = { resolve: () => session };
  return { sessions: sessions as SessionManager } as unknown as ToolDeps;
}

function reviewTool() {
  const t = LIVE_CONTROL_TOOLS.find((x) => x.name === ReticleTool.REVIEW);
  if (t === undefined) {
    throw new Error('no reticle_review tool');
  }
  return t;
}

interface ReviewShape {
  marks: { id: string; note: string; fix: string; source?: { file: string; line: number } }[];
  pendingCount: number;
  resolved?: boolean;
}

function projectRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'reticle-review-'));
  onTestFinished(() => removeTempDirSync(root));
  return root;
}

function tab(root: string, sessionId: string): Session {
  const session = new Session({ ...HELLO, sessionId }, fakeSocket, () => 0);
  session.artifactRoot = root;
  return session;
}

describe('project review marks (#1246)', () => {
  it('lists a mark after reload and resolves the original id, even after another mark arrives', async () => {
    const root = projectRoot();
    const first = tab(root, 'first');
    first.pushEvent(markEvent());
    const original = first.pendingMarks()[0];
    const next = tab(root, 'next');
    const review = (args: Record<string, unknown>) => reviewTool().handler(depsFor(next), args);
    expect(await review({ all: true })).toMatchObject({
      marks: [{ id: original?.id, note: original?.note, source: original?.source }],
      pendingCount: 1,
    });
    expect(next.info().pendingMarks).toBe(1);
    next.pushEvent(markEvent({ note: 'another problem' }));
    expect(await review({ resolve: original?.id })).toMatchObject({
      resolved: true,
      resolvedNote: original?.note,
      marks: [{ note: 'another problem' }],
      pendingCount: 1,
    });
    expect(await review({ resolve: original?.id })).toMatchObject({ resolved: false });
    first.pushEvent(markEvent({ note: 'from a still open tab' }));
    const later = tab(root, 'later');
    expect(later.pendingMarks().map((m) => m.note)).toEqual([
      'another problem',
      'from a still open tab',
    ]);
    expect(later.allMarks()).toContainEqual(
      expect.objectContaining({
        id: original?.id,
        status: MarkStatus.RESOLVED,
      }),
    );
  });

  it('shares live resolutions when one lease root has a trailing separator', () => {
    const root = projectRoot();
    const first = tab(root + sep, 'first');
    first.pushEvent(markEvent());
    const second = tab(root, 'second');
    expect(second.resolveMark(first.pendingMarks()[0]?.id ?? '')).toBe(true);
    expect(first.pendingMarks()).toEqual([]);
  });

  it('does not mirror the text of a resolved note to viewers outside the project', async () => {
    const received: string[] = [];
    const socket = { readyState: 1, send: (p: string) => received.push(p) } as unknown as WebSocket;
    const viewer = new Session({ ...HELLO, sessionId: 'viewer' }, socket, () => 0);
    const session = tab(projectRoot(), 'owner');
    session.setViewers(() => [viewer]);
    session.pushEvent(markEvent({ note: 'Private review text' }));
    await reviewTool().handler(depsFor(session), { resolve: session.pendingMarks()[0]?.id });
    expect(session.pendingMarkCount()).toBe(0);
    expect(received.join('')).not.toContain('Private review text');
  });

  it('isolates projects even for identical notes and when a tab adopts another root', () => {
    const first = tab(projectRoot(), 'first');
    first.pushEvent(markEvent());
    const other = tab(projectRoot(), 'other');
    expect(other.allMarks()).toEqual([]);
    other.pushEvent(markEvent());
    expect(other.resolveMark(first.pendingMarks()[0]?.id ?? '')).toBe(false);
    other.artifactRoot = projectRoot();
    expect(other.pendingMarkCount()).toBe(0);
  });

  it('keeps unbound tabs private and lets a read-only tab review its own marks', () => {
    const first = new Session(HELLO, fakeSocket, () => 0);
    first.pushEvent(markEvent());
    expect(new Session(HELLO, fakeSocket, () => 0).allMarks()).toEqual([]);
    const blocked = join(projectRoot(), 'not-a-folder');
    writeFileSync(blocked, '');
    const local = tab(blocked, 'local');
    local.pushEvent(markEvent());
    expect(local.pendingMarkCount()).toBe(1);
    expect(local.resolveMark(local.pendingMarks()[0]?.id ?? '')).toBe(true);
  });

  it('reads the existing ledger without session ids and ignores malformed rows', () => {
    const root = projectRoot();
    const old = {
      note: 'old note',
      anchor: 'testid:cta',
      strategy: MarkAnchorStrategy.TESTID,
      status: MarkStatus.PENDING,
    };
    writeFileSync(
      join(root, ReticleDir.NOTES_FILE),
      JSON.stringify({
        notes: { [noteKey(old)]: old, invalid: null, broken: { ...old, status: 'bad' } },
      }),
    );
    const restored = tab(root, 'restored');
    expect(restored.pendingMarks().map((m) => m.note)).toEqual([old.note]);
    expect(restored.resolveMark(restored.pendingMarks()[0]?.id ?? '')).toBe(true);
    expect(tab(root, 'later').pendingMarkCount()).toBe(0);
  });
});

describe('reticle_review tool — human marks ingested from HUMAN_MARK events', () => {
  it('lists a pinned mark with a source-aware fix hint, then resolves it', async () => {
    const session = new Session(HELLO, fakeSocket, () => 0);
    session.pushEvent(markEvent());

    const listed = (await reviewTool().handler(depsFor(session), {})) as ReviewShape;
    expect(listed.pendingCount).toBe(1);
    expect(listed.marks).toHaveLength(1);
    const mark = listed.marks[0];
    expect(mark?.note).toBe('Submit button is misaligned');
    expect(mark?.source).toEqual({ file: 'src/Checkout.tsx', line: 42 });
    expect(mark?.fix).toContain('src/Checkout.tsx:42');
    expect(mark?.fix).toContain('reticle_session { action: "review", resolve:');

    const resolved = (await reviewTool().handler(depsFor(session), {
      resolve: mark?.id,
    })) as ReviewShape;
    expect(resolved.resolved).toBe(true);
    expect(resolved.pendingCount).toBe(0);
    expect(resolved.marks).toHaveLength(0);
  });

  it('falls back to the element label in the fix hint when no source was stamped', async () => {
    const session = new Session(HELLO, fakeSocket, () => 0);
    session.pushEvent(
      markEvent({ source: undefined, label: 'Buy now CTA', anchor: 'role:button:Buy now' }),
    );
    const listed = (await reviewTool().handler(depsFor(session), {})) as ReviewShape;
    expect(listed.marks[0]?.fix).toContain('"Buy now CTA"');
  });

  it('ignores a malformed mark (empty note) — the boundary narrows it away', async () => {
    const session = new Session(HELLO, fakeSocket, () => 0);
    session.pushEvent(markEvent({ note: '' }));
    const listed = (await reviewTool().handler(depsFor(session), {})) as ReviewShape;
    expect(listed.pendingCount).toBe(0);
  });

  it('surfaces pending marks in session.info() only when > 0 (zero adds nothing to the payload)', () => {
    const session = new Session(HELLO, fakeSocket, () => 0);
    expect('pendingMarks' in session.info()).toBe(false);
    expect('review_suggestion' in session.info()).toBe(false);

    session.pushEvent(markEvent());
    session.pushEvent(markEvent({ note: 'second issue' }));
    const info = session.info();
    expect(info.pendingMarks).toBe(2);
    expect(info.review_suggestion).toMatch(/flagged 2 issues/);
    expect(info.review_suggestion).toMatch(/reticle_session\{action:"review"\}/);

    // Resolving a mark drops the count; resolving all removes the fields again.
    const pending = session.pendingMarks();
    session.resolveMark(pending[0]?.id ?? '');
    session.resolveMark(pending[1]?.id ?? '');
    expect('pendingMarks' in session.info()).toBe(false);
  });

  it('narrates "✓ fixed: <note>" to the live panel when a mark is resolved', async () => {
    const sends: string[] = [];
    const socket = { readyState: 1, send: (p: string) => sends.push(p) } as unknown as WebSocket;
    const session = new Session(HELLO, socket, () => 0);
    session.pushEvent(markEvent({ note: 'button misaligned' }));
    const listed = (await reviewTool().handler(depsFor(session), {})) as ReviewShape;
    await reviewTool().handler(depsFor(session), { resolve: listed.marks[0]?.id });

    const narrate = sends
      .map((s) => JSON.parse(s) as { name: string; args: { text: string } })
      .find((m) => 'narrate' === m.name);
    expect(narrate).toBeDefined();
    expect(narrate?.args.text).toContain('button misaligned');
    expect(narrate?.args.text).toContain('fixed');
  });

  it('does NOT narrate when resolve is a no-op (unknown / already-resolved id)', async () => {
    const sends: string[] = [];
    const socket = { readyState: 1, send: (p: string) => sends.push(p) } as unknown as WebSocket;
    const session = new Session(HELLO, socket, () => 0);
    session.pushEvent(markEvent());
    await reviewTool().handler(depsFor(session), { resolve: 'm999' });
    expect(sends.some((s) => s.includes('narrate'))).toBe(false);
  });

  it('all:true includes resolved marks in history', async () => {
    const session = new Session(HELLO, fakeSocket, () => 0);
    session.pushEvent(markEvent());
    const first = (await reviewTool().handler(depsFor(session), {})) as ReviewShape;
    await reviewTool().handler(depsFor(session), { resolve: first.marks[0]?.id });
    const all = (await reviewTool().handler(depsFor(session), { all: true })) as ReviewShape;
    expect(all.marks).toHaveLength(1);
    expect(all.pendingCount).toBe(0);
  });
});
