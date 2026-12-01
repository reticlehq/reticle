/**
 * Asked for: one HUD and one pointer for a run, never two. An agent that drove a page and a
 * desktop app in one task showed the page's HUD and pointer and the screen's HUD and pointer at
 * once. While a desktop realm is joined, its HUD shows the run, and every page stands down; when
 * the last desktop realm leaves, the pages show their HUD again.
 */
import { describe, expect, it } from 'vitest';
import { ReticleCommand } from '@reticlehq/core';
import { attachHudOwner } from '@/start-wiring.js';

interface Fake {
  id: string;
  url: string;
  sent: Record<string, unknown>[];
  command: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean }>;
}

function fake(id: string, url: string): Fake {
  const f: Fake = {
    id,
    url,
    sent: [],
    command: (name, args) => {
      if (ReticleCommand.SESSION_CONFIG === name) {
        f.sent.push(args);
      }
      return Promise.resolve({ ok: true });
    },
  };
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

describe('one HUD for a run', () => {
  it('tells every page to stand down while a desktop app is joined, and to come back after', async () => {
    const b = bridge();
    attachHudOwner(b as never);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    expect(page.sent).toEqual([]);
    const app = fake('cu-Mail-1', 'app://Mail/');
    b.join(app);
    expect(page.sent).toEqual([{ elsewhere: true }]);
    expect(app.sent).toEqual([]);
    await b.leave(app);
    expect(page.sent).toEqual([{ elsewhere: true }, { elsewhere: false }]);
  });

  it('tells a page that joins while a desktop app is joined, at once', () => {
    const b = bridge();
    attachHudOwner(b as never);
    b.join(fake('cu-Mail-1', 'app://Mail/'));
    const late = fake('tab-2', 'http://localhost:3000/');
    b.join(late);
    expect(late.sent).toEqual([{ elsewhere: true }]);
  });

  it('says each thing to a page once', () => {
    const b = bridge();
    attachHudOwner(b as never);
    const page = fake('tab-1', 'http://localhost:5173/');
    b.join(page);
    b.join(fake('cu-Mail-1', 'app://Mail/'));
    b.join(fake('cu-Notes-2', 'app://Notes/'));
    expect(page.sent).toEqual([{ elsewhere: true }]);
  });
});
