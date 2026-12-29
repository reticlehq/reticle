/**
 * The page's host of the control panel. Seen on a live page: the old "Resume agent" card showed
 * behind the new panel, because it is drawn outside the old dock. A person's takeover is now the
 * panel's, and the old card is not shown.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind, ReticleCommand } from '@reticlehq/core';
import type { ControlIntent } from '../presenter/presenter-config.js';
import { PageHost } from './page-host.js';

let host: PageHost | undefined;
const sent: ControlIntent[] = [];
afterEach(() => {
  host?.destroy();
  host = undefined;
  sent.length = 0;
  localStorage.clear();
});

const mount = (): PageHost => {
  host = new PageHost({ onControl: (intent) => sent.push(intent), now: () => 1000 });
  host.mount();
  host.sessionStart();
  return host;
};

describe('the page host of the control panel', () => {
  it("shows a person's takeover on the panel, and sends it on", () => {
    const h = mount();
    h.control({ kind: HumanControlKind.TAKEOVER });
    expect(h.panel.hud.state.takeover).toBe(true);
    h.control({ kind: HumanControlKind.HANDBACK });
    expect(h.panel.hud.state.takeover).toBe(false);
    expect(sent.map((i) => i.kind)).toEqual([HumanControlKind.TAKEOVER, HumanControlKind.HANDBACK]);
  });

  it('draws no card of the old panel', () => {
    mount();
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('');
    expect(css).toContain('[data-reticle-takeover][data-tone="you"]');
    expect(css).toContain('[data-reticle-dock]');
  });

  it("puts the agent's reason under its step, not on a row of its own", () => {
    const h = mount();
    h.narrate('Check the count rises', 'why');
    h.log('act', 'click button "Add"');
    const steps = h.panel.hud.state.run?.steps ?? [];
    expect(steps.map((s) => s.text)).toEqual(['click button "Add"']);
    expect(steps[0]?.why).toBe('Check the count rises');
  });

  it('shows an ask on the panel only', () => {
    const h = mount();
    h.handlePush({
      name: ReticleCommand.ASK,
      args: { askId: 'a1', question: 'Which plan?', kind: 'choice', options: ['Free', 'Pro'] },
    });
    expect(h.panel.hud.state.ask?.askId).toBe('a1');
    expect(
      document.querySelector('[data-reticle-ask]:not([data-reticle-ask="takeover"])'),
    ).toBeNull();
  });

  // The panel's Settings switches were not connected: the old page code read the old settings.
  it("hides the pointer tip when the panel's switch is off", async () => {
    const h = mount();
    document.querySelector<HTMLElement>('[data-hud-act="panel"]')?.click();
    document.querySelector<HTMLElement>('[data-hud-act="tab"][data-hud-tab="settings"]')?.click();
    document
      .querySelector<HTMLElement>('[data-hud-act="setting"][data-hud-value="pointerTip"]')
      ?.click();
    await h.beforeAct('e404', 'click', 'button "Add"');
    expect(document.querySelector('[data-reticle-no-tip]')).not.toBeNull();
  });

  it("gates Spotlight and sponsored lines on the panel's switches", () => {
    const h = mount();
    expect(h.view()).toEqual({ pointerTip: true, spotlight: true, sponsored: false });
    document.querySelector<HTMLElement>('[data-hud-act="panel"]')?.click();
    document.querySelector<HTMLElement>('[data-hud-act="tab"][data-hud-tab="settings"]')?.click();
    document
      .querySelector<HTMLElement>('[data-hud-act="setting"][data-hud-value="spotlight"]')
      ?.click();
    expect(h.view().spotlight).toBe(false);
  });

  // Seen in the e2e battery: Pause reached the daemon, the daemon's echo did not reach the panel,
  // so the capsule never offered Resume.
  it("follows the daemon's state echo, so a paused run offers Resume", () => {
    const h = mount();
    h.log('act', 'click button "Add"');
    h.handlePush({ name: ReticleCommand.PRESENTER, args: { state: 'paused' } });
    expect(h.panel.hud.state.session).toBe('paused');
    expect(document.querySelector('[data-hud-act="resume"]')).not.toBeNull();
  });

  it('shows person detection off on the HUD when sharedDriver is on without clearing an active takeover pause', () => {
    const h = mount();
    h.control({ kind: HumanControlKind.TAKEOVER });
    expect(h.panel.hud.state.takeover).toBe(true);

    // Turning sharedDriver on marks the HUD and leaves the active takeover pause intact.
    h.setSharedDriver(true);
    expect(h.panel.hud.state.sharedDriver).toBe(true);
    expect(h.panel.hud.state.takeover).toBe(true);
    expect(document.querySelector('[data-hud-part="capsule"]')?.textContent).toContain(
      'Person detection off',
    );

    // Explicit daemon resume clears takeover, while person detection off stays visible until disabled.
    h.handlePush({ name: ReticleCommand.PRESENTER, args: { state: 'active' } });
    expect(h.panel.hud.state.takeover).toBe(false);
    expect(document.querySelector('[data-hud-part="capsule"]')?.textContent).toContain(
      'Person detection off',
    );

    h.setSharedDriver(false);
    expect(h.panel.hud.state.sharedDriver).toBe(false);
    expect(document.querySelector('[data-hud-part="capsule"]')?.textContent).not.toContain(
      'Person detection off',
    );
  });
});
