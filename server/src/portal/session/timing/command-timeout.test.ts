import { describe, expect, it } from 'vitest';
import { AppRuntime } from '@reticlehq/core';
import { commandTimeoutMessage, LEASED_TIMEOUT_LEAD } from './command-timeout.js';
import { recoveryFor } from '@/surface/tools/error-recovery.js';

const TAURI = 'http://localhost:5175/';
const ELECTRON = 'file:///Users/me/app/dist/index.html';
const WEB = 'http://localhost:3000/dashboard';

describe('commandTimeoutMessage — an 8s timeout should say what to DO', () => {
  it('keeps the bare fact for an ordinary web page', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: WEB,
      hidden: false,
      runtime: 'web',
    });
    expect(message).toContain("command 'snapshot' timed out after 8000ms");
    // No desktop advice on a web page — a wrong explanation is worse than none.
    expect(message).not.toMatch(/Space|WKWebView/);
  });

  /**
   * The case this exists for: a Tauri window hidden BEFORE its webview was first presented never
   * loads its page, so every command times out with nothing saying why. Eight seconds of silence
   * followed by "timed out" sends someone hunting through their own app code for a bug that is not
   * there.
   */
  it('explains the hidden-before-load trap for a Tauri session that has gone quiet', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: true,
      runtime: 'tauri',
    });
    expect(message).toContain('WKWebView');
    expect(message).toMatch(/on_page_load/);
    // It must still carry the original fact — the advice is added, never substituted.
    expect(message).toContain("command 'snapshot' timed out after 8000ms");
  });

  /**
   * A page that was heard from moments ago is executing JavaScript, so "hung/hidden/suspended" cannot
   * be the explanation whatever `hidden` reports — the two facts contradict, and the fresher one wins.
   *
   * This is an invariant, not a war story: the Tauri investigation that prompted it went fully silent
   * instead (`lastSeenMs` 15s at timeout), so the hidden-window diagnosis was right THERE. The branch
   * exists for the genuinely different state where the SDK is still talking.
   */
  it('says the page is alive when events are still arriving, overriding the hidden story', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: true,
      runtime: 'tauri',
      lastSeenMs: 120,
    });
    expect(message).toContain('ALIVE');
    expect(message).toMatch(/OUT and not back IN/);
    // The hidden-window diagnosis must NOT also appear — two contradictory causes is worse than one.
    expect(message).not.toMatch(/never presents|on_page_load/);
  });

  it('keeps the hidden-window diagnosis when the page has genuinely gone quiet', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: true,
      runtime: 'tauri',
      lastSeenMs: 30_000,
    });
    expect(message).toMatch(/on_page_load/);
    expect(message).not.toContain('ALIVE');
  });

  /**
   * The ordering is INFERRED, never observed — the only evidence here is `hidden === true`. Measured
   * on a Tauri shell pointed at an external http origin whose window nothing ever hid: the message
   * prescribed a fix for a mistake that had not been made, and two rounds of debugging went into the
   * wrong place. A confidently wrong cause is worse than a bare timeout, which at least sends the
   * reader looking. So the message must rank causes rather than assert one.
   */
  it('offers more than one cause instead of asserting the ordering as fact', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: true,
      runtime: 'tauri',
    });
    expect(message).toMatch(/likely|most likely/i);
    expect(message).toMatch(/\(2\)/);
    expect(message).not.toMatch(/never presents, so it never runs/);
  });

  /**
   * The advice used to blame occlusion, which is measurably false: a LOADED Tauri webview answers
   * while minimized, app-hidden, occluded and on another Space. Telling someone to go move a window
   * costs them the hour this message exists to save, so the wrong cause must not come back.
   */
  it('does not blame occlusion or Spaces, which do not suspend a loaded webview', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: true,
      runtime: 'tauri',
    });
    expect(message).not.toMatch(/Space|occlud|suspend/i);
  });

  /**
   * Hiding AFTER load used to be documented as safe. A hidden macOS WKWebView has been observed
   * to go quiet after a pause, even though capture still works — and the timeout must not send
   * someone back to hide() as the fix, even on a machine that never hits that pause.
   */
  it('does not claim that hiding after load is safe', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: true,
      runtime: 'tauri',
    });
    expect(message).not.toMatch(/hiding it is safe/i);
    expect(message).toMatch(/off-screen/);
    // Rank the pause as observed, never as a fact every Mac will hit.
    expect(message).toMatch(/observed/);
    expect(message).not.toMatch(/stops answering/);
  });

  /**
   * Electron shows its window before hiding it, so it never hits this. Diagnosing it there would
   * send the user to change code that was never the problem.
   */
  it('does not offer the Tauri diagnosis on Electron', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: ELECTRON,
      hidden: true,
      runtime: 'electron',
    });
    expect(message).not.toContain('WKWebView');
  });

  it('says nothing when the page reports itself visible', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: TAURI,
      hidden: false,
      runtime: 'tauri',
    });
    expect(message).not.toContain('WKWebView');
  });

  /**
   * A Tauri dev server and a plain web app both live on http://localhost — the URL cannot tell them
   * apart, so a hidden localhost page must NOT be diagnosed as Tauri. The runtime is only knowable
   * when the app said so.
   */
  it('does not guess Tauri from a localhost URL alone', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: 'http://localhost:3000/',
      hidden: true,
      runtime: 'web',
    });
    expect(message).not.toContain('WKWebView');
  });

  it('diagnoses a tauri:// origin without needing any hint', () => {
    const message = commandTimeoutMessage('snapshot', 8000, {
      url: 'tauri://localhost/',
      hidden: true,
    });
    expect(message).toContain('WKWebView');
  });

  /**
   * A background web tab keeps reporting in while its throttled frames miss the command, so it hit
   * the one-way-transport branch, and the agent went debugging its own network (#1416).
   */
  describe('a hidden web tab', () => {
    it('names the hidden tab and the lease, not the transport, even when recently heard', () => {
      const message = commandTimeoutMessage('match', 8000, {
        url: WEB,
        hidden: true,
        runtime: 'web',
        lastSeenMs: 120,
      });
      expect(message).toContain("command 'match' timed out after 8000ms");
      expect(message).toMatch(/background tab/);
      expect(message).toContain(`reticle_lease { action: "acquire", url: "${WEB}" }`);
      expect(message).not.toMatch(/OUT and not back IN|bridge→page/);
    });

    // A URL cannot tell a browser tab from a desktop dev server: both are http://localhost. With no
    // reported runtime the message must not send a hidden desktop window to "bring the tab forward".
    it('does not guess a browser tab from an http URL when the runtime is unreported', () => {
      const message = commandTimeoutMessage('match', 8000, { url: TAURI, hidden: true });
      expect(message).not.toMatch(/background tab|reticle_lease/);
    });

    it('keeps the one-way advice for a visible page that was heard recently', () => {
      const message = commandTimeoutMessage('match', 8000, {
        url: WEB,
        hidden: false,
        runtime: 'web',
        lastSeenMs: 120,
      });
      expect(message).toMatch(/OUT and not back IN/);
      expect(message).not.toMatch(/background tab|reticle_lease/);
    });

    it('leaves the Tauri and Electron paths as they were', () => {
      const tauri = commandTimeoutMessage('snapshot', 8000, {
        url: TAURI,
        hidden: true,
        runtime: 'tauri',
      });
      expect(tauri).toContain('WKWebView');
      expect(tauri).not.toMatch(/background tab/);
      const electron = commandTimeoutMessage('snapshot', 8000, {
        url: ELECTRON,
        hidden: true,
        runtime: 'electron',
      });
      expect(electron).not.toMatch(/background tab/);
    });
  });
});

// Seen in a live run on Dia: a first window capture of the desktop realm timed out, and the agent was
// told about a backgrounded tab and a lease. A desktop app is neither: say what helps there.
describe('a desktop app that did not answer in time', () => {
  it('gets desktop advice, not the advice for a browser tab', () => {
    const message = commandTimeoutMessage('capture', 8000, { url: 'app://Dia/', hidden: false });
    expect(message).toContain('desktop app');
    expect(message).not.toContain('tab');
  });
});

// #2781: on a frozen leased tab the timeout told the agent to "ask the human to bring it to the front".
// Reticle owns a leased tab, so nothing is in the background and no person can help.
describe('commandTimeoutMessage on a leased tab', () => {
  it('says the page itself is busy or stopped, not in the background', () => {
    const msg = commandTimeoutMessage('act', 8000, {
      url: 'http://localhost:8765/freeze.html',
      hidden: false,
      runtime: AppRuntime.WEB,
      lastSeenMs: 9000,
      leased: true,
    });
    expect(msg).toContain(LEASED_TIMEOUT_LEAD);
    expect(msg).not.toMatch(/front/);
  });

  it('keeps the lease story when the page still reports in', () => {
    const msg = commandTimeoutMessage('snapshot', 8000, {
      url: 'https://books.toscrape.com/',
      hidden: false,
      lastSeenMs: 100,
      leased: true,
    });
    expect(msg).toContain(LEASED_TIMEOUT_LEAD);
  });
});

describe('recoveryFor a leased-tab timeout', () => {
  it('does not send the agent to a person or to another lease', () => {
    const hint = recoveryFor(
      `command 'act' timed out after 8000ms. ${LEASED_TIMEOUT_LEAD} more words`,
    );
    expect(hint).toBeDefined();
    expect(hint).not.toMatch(/bring it to the front/);
    expect(hint).toMatch(/console/);
  });
});
