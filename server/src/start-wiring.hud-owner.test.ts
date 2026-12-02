/**
 * Asked for: one HUD and one pointer for a run, never two. An agent that drove a page and a
 * desktop app in one task showed the page's HUD and pointer and the screen's HUD and pointer at
 * once. While a desktop realm is joined, its HUD shows the run, and every page stands down; when
 * the last desktop realm leaves, the pages show their HUD again.
 */
import { describe, expect, it } from 'vitest';
import {
  EventType,
  HUMAN_DONE,
  HumanControlKind,
  PEER_ADAPTER,
  ReticleCommand,
} from '@reticlehq/core';
import { attachHudOwner } from '@/start-wiring.js';
import { rememberAskOwner, resetAskOwners } from '@/portal/session/human/ask-owners.js';

interface Fake {
  id: string;
  url: string;
  adapters: string[];
  sent: Record<string, unknown>[];
  command: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean }>;
  controls: unknown[];
  applyHumanControl: (control: unknown) => void;
  onEvent: (listener: (event: { type: string; data: unknown }) => void) => () => void;
  emit: (type: string, data: unknown) => void;
}

function fake(id: string, url: string): Fake {
  const f: Fake = {
    id,
    url,
    adapters: url.startsWith('app://') ? [PEER_ADAPTER] : [],
    sent: [],
    command: (name, args) => {
      if (ReticleCommand.SESSION_CONFIG === name) {
        f.sent.push(args);
      }
      return Promise.resolve({ ok: true });
    },
    controls: [],
    applyHumanControl: (control) => {
      f.controls.push(control);
    },
    onEvent: (listener) => {
      listeners.push(listener);
      return () => undefined;
    },
    emit: (type, data) => {
      listeners.forEach((listener) => {
        listener({ type, data });
      });
    },
  };
  const listeners: ((event: { type: string; data: unknown }) => void)[] = [];
  return f;
}

function bridge() {
  const live: Fake[] = [];
  let created: (s: Fake) => void = () => undefined;
  let ended: (s: Fake) => Promise<void> = () => Promise.resolve();
  return {
    live,
    sessions: { all: () => live },
    attachSessionCreate: (h: (s: Fake) => void) => {
      created = h;
    },
    attachSessionEnd: (h: (s: Fake) => Promise<void>) => {
      ended = h;
    },
    join(s: Fake) {
      live.push(s);
      created(s);
    },
    async leave(s: Fake) {
      live.splice(live.indexOf(s), 1);
      await ended(s);
    },
  };
}

/**
 * A panel on the screen. On macOS a joined desktop app shows the panel, and it reads the stream as a
 * panel: that is what makes the pages stand down, not the desktop session itself.
 */
function screenPanel() {
  let readers = 0;
  let changed: (c: boolean) => void = () => undefined;
  return {
    presence: {
      connected: () => 0 < readers,
      onChange: (l: (c: boolean) => void) => {
        changed = l;
      },
    },
    open() {
      readers += 1;
      changed(true);
    },
    close() {
      readers -= 1;
      changed(0 < readers);
    },
  };
}

describe('one HUD for a run', () => {
  it('tells every page to stand down while a desktop app shows its panel, and to come back after', async () => {
    const b = bridge();
    const panel = screenPanel();
    attachHudOwner(b as never, panel.presence);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    expect(page.sent).toEqual([]);
    const app = fake('cu-Mail-1', 'app://Mail/');
    b.join(app);
    panel.open();
    expect(page.sent).toEqual([{ elsewhere: true }]);
    expect(app.sent).toEqual([]);
    panel.close();
    await b.leave(app);
    expect(page.sent).toEqual([{ elsewhere: true }, { elsewhere: false }]);
  });

  // Found in review: on Windows and Linux a joined desktop app has no panel, and every page hid its
  // HUD anyway. The person had no Pause and no Stop for the whole run.
  it('keeps the HUD of every page when a desktop app joins with no panel (Windows, Linux)', () => {
    const b = bridge();
    attachHudOwner(b as never, screenPanel().presence);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    b.join(fake('cu-Notepad-1', 'app://Notepad/'));
    expect(page.sent).toEqual([]);
  });

  it('tells a page that joins while a desktop app shows its panel, at once', () => {
    const b = bridge();
    const panel = screenPanel();
    attachHudOwner(b as never, panel.presence);
    b.join(fake('cu-Mail-1', 'app://Mail/'));
    panel.open();
    const late = fake('tab-2', 'http://localhost:3000/');
    b.join(late);
    expect(late.sent).toEqual([{ elsewhere: true }]);
  });

  // Found in review: a page was taken for a desktop app by its url, and an Electron page can load
  // from app://. That page kept its HUD under the panel. A peer is known by its hello.
  it('tells an Electron page that loads from app:// to stand down: it is a page, not a peer', () => {
    const b = bridge();
    const panel = screenPanel();
    attachHudOwner(b as never, panel.presence);
    panel.open();
    const electron = { ...fake('tab-e', 'app://local/index.html'), adapters: ['electron'] };
    b.join(electron);
    expect(electron.sent).toEqual([{ elsewhere: true }]);
  });

  it('says each thing to a page once', () => {
    const b = bridge();
    const panel = screenPanel();
    attachHudOwner(b as never, panel.presence);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    b.join(fake('cu-Mail-1', 'app://Mail/'));
    panel.open();
    b.join(fake('cu-Notes-2', 'app://Notes/'));
    panel.open();
    expect(page.sent).toEqual([{ elsewhere: true }]);
  });

  // The pages stood down, so the desktop HUD's Pause and End are the only ones the person has.
  it('gives the pause, resume and end of the desktop HUD to every page that stood down', async () => {
    const b = bridge();
    const panel = screenPanel();
    attachHudOwner(b as never, panel.presence);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    const app = fake('cu-Mail-1', 'app://Mail/');
    b.join(app);
    panel.open();
    app.emit(EventType.HUMAN_CONTROL, { kind: HumanControlKind.PAUSE });
    app.emit(EventType.HUMAN_CONTROL, { kind: HumanControlKind.RESUME });
    // Done is the person's answer to the agent on the desktop, not a control of the page.
    app.emit(EventType.HUMAN_CONTROL, { kind: HumanControlKind.MESSAGE, text: HUMAN_DONE });
    app.emit(EventType.HUMAN_CONTROL, { kind: HumanControlKind.END });
    expect(page.controls).toEqual([
      { kind: HumanControlKind.PAUSE },
      { kind: HumanControlKind.RESUME },
      { kind: HumanControlKind.END },
    ]);
    // A page that shows its own HUD keeps its own controls.
    panel.close();
    await b.leave(app);
    const later = fake('cu-Notes-2', 'app://Notes/');
    b.join(later);
    await b.leave(later);
    later.emit(EventType.HUMAN_CONTROL, { kind: HumanControlKind.PAUSE });
    expect(page.controls).toHaveLength(3);
  });

  // One panel for every realm: the agent asked on a page, and the person answered on the
  // panel. The answer reached the desktop session's inbox, and the agent, which reads the page's,
  // waited for an answer it had been given.
  it("gives an answer on the panel to the session that asked, not to the panel's own", () => {
    resetAskOwners();
    const b = bridge();
    attachHudOwner(b as never);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    const app = fake('cu-Mail-1', 'app://Mail/');
    b.join(app);
    rememberAskOwner('a1', 'tab-1');
    const answer = { kind: HumanControlKind.ANSWER, askId: 'a1', value: ['Yearly'] };
    app.emit(EventType.HUMAN_CONTROL, answer);
    expect(page.controls).toEqual([answer]);
    // An answer to the panel's own ask stays with the panel's session.
    rememberAskOwner('a2', 'cu-Mail-1');
    app.emit(EventType.HUMAN_CONTROL, { kind: HumanControlKind.ANSWER, askId: 'a2', value: 'x' });
    expect(page.controls).toHaveLength(1);
  });
});

describe('one panel for a run: the control panel', () => {
  it('tells every page to stand down while a panel reads the run, and to come back after', () => {
    const b = bridge();
    let connected = false;
    let changed: (c: boolean) => void = () => undefined;
    const panel = {
      connected: () => connected,
      onChange: (l: (c: boolean) => void) => {
        changed = l;
      },
    };
    attachHudOwner(b as never, panel);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    expect(page.sent).toEqual([]);
    connected = true;
    changed(true);
    expect(page.sent).toEqual([{ elsewhere: true }]);
    const late = fake('tab-2', 'http://localhost:3000/');
    b.join(late);
    expect(late.sent).toEqual([{ elsewhere: true }]);
    connected = false;
    changed(false);
    expect(page.sent).toEqual([{ elsewhere: true }, { elsewhere: false }]);
  });
});
