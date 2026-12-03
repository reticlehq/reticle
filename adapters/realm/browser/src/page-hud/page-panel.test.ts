/**
 * Asked for: one control panel in the browser and on the computer. The page showed the new run bar
 * over the old panel, and while a run was on, the old dock that held Settings, Flows and Notes was
 * hidden: a person who opened the panel during a run could reach none of them. The page now mounts
 * the same panel as the computer, fed from what the page already hears.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind, ReticleCommand, SessionState } from '@reticlehq/core';
import { CapsuleAct } from '../hud/capsule.js';
import { HudTab, StepResult } from '../hud/hud-state.js';
import { HUD_TAB_ATTR, PanelAct } from '../hud/hud-views.js';
import type { ControlIntent } from '../presenter/presenter-config.js';
import { PagePanel } from './page-panel.js';

let panel: PagePanel | undefined;
const sent: ControlIntent[] = [];
const filled: { target: string; value: string }[] = [];
afterEach(() => {
  panel?.destroy();
  panel = undefined;
  sent.length = 0;
  filled.length = 0;
  localStorage.clear();
});

const mount = (): PagePanel => {
  panel = new PagePanel({
    emit: (intent) => sent.push(intent),
    fillSecret: (target, value) => {
      filled.push({ target, value });
      return true;
    },
    now: () => 1000,
  });
  panel.mount(document.body);
  return panel;
};
const q = <T extends Element = HTMLElement>(sel: string): T | null =>
  document.querySelector<T>(sel);
const capsule = (): string => q('.rh-capsule')?.textContent ?? '';
const act = (name: string): HTMLElement | null => q(`[data-hud-act="${name}"]`);
const tab = (name: HudTab): HTMLElement | null =>
  q(`[data-hud-act="${PanelAct.TAB}"][${HUD_TAB_ATTR}="${name}"]`);

describe('the control panel of a page', () => {
  it('is the same panel as the computer, at the right of the page', () => {
    mount();
    expect(q('[data-reticle-panel]')?.getAttribute('data-place')).toBe('right');
    expect(q('.rh-capsule')).not.toBeNull();
  });

  it('reaches Settings, Memory and Impact while a run is on', () => {
    const p = mount();
    p.start();
    p.step('click button "Add"');
    act(CapsuleAct.PANEL)?.click();
    for (const name of [HudTab.SETTINGS, HudTab.MEMORY, HudTab.IMPACT, HudTab.ACTIVITY]) {
      expect(tab(name), `tab ${name}`).not.toBeNull();
    }
    tab(HudTab.SETTINGS)?.click();
    expect(p.hud.state.panel.tab).toBe(HudTab.SETTINGS);
  });

  it('shows each step and what it did', () => {
    const p = mount();
    p.start();
    const handle = p.step('click button "Add"');
    expect(capsule()).toContain('click button "Add"');
    handle.result(StepResult.OK);
    const run = p.hud.state.run;
    expect(run?.steps.at(-1)?.result).toBe(StepResult.OK);
  });

  it('sends the person controls out as the page always sent them', () => {
    const p = mount();
    p.start();
    p.step('fill textbox "Name"');
    act(CapsuleAct.PAUSE)?.click();
    expect(sent.at(-1)).toEqual({ kind: HumanControlKind.PAUSE });
  });

  it('follows the session the daemon pushes, and a turn of the person is an ask', () => {
    const p = mount();
    p.start();
    p.setState(SessionState.PAUSED);
    expect(p.hud.state.session).toBe(SessionState.PAUSED);
    p.setState(SessionState.ACTIVE, 'Your turn: check the total', 'ask');
    expect(p.hud.state.ask?.question).toBe('Your turn: check the total');
  });

  it('shows an ask from the agent, and fills a secret into the field it names', () => {
    const p = mount();
    p.start();
    p.push({
      name: ReticleCommand.ASK,
      args: { askId: 'a1', question: 'Password?', kind: 'secret', target: 'e7' },
    });
    expect(p.hud.state.ask?.askId).toBe('a1');
    act(CapsuleAct.ANSWER)?.click();
    const form = q<HTMLFormElement>(`form[data-hud-form="${PanelAct.ANSWER_SECRET}"]`);
    const input = form?.querySelector('input');
    expect(input).not.toBeNull();
    if (input !== null && input !== undefined && form !== null) {
      input.value = 'hunter2';
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    }
    expect(filled).toEqual([{ target: 'e7', value: 'hunter2' }]);
    expect(JSON.stringify(sent)).not.toContain('hunter2');
  });

  it("shows the agent's plan and the saved flows", () => {
    const p = mount();
    p.start();
    p.push({ name: ReticleCommand.AGENT_PLAN, args: { steps: ['Open cart', 'Pay'] } });
    expect(p.hud.state.run?.plan).toEqual(['Open cart', 'Pay']);
    p.push({ name: ReticleCommand.FLOWS, args: { flows: [{ name: 'checkout' }] } });
    expect(p.hud.state.flows.map((f) => f.name)).toEqual(['checkout']);
  });

  it('says where it tried to reach Reticle, and steps aside while a panel elsewhere shows the run', () => {
    const p = mount();
    p.unreachable('http://localhost:4400');
    expect(p.hud.state.unreachable).toBeDefined();
    p.stepAside(true);
    expect(q('[data-reticle-panel]')?.hasAttribute('hidden')).toBe(true);
    p.stepAside(false);
    expect(q('[data-reticle-panel]')?.hasAttribute('hidden')).toBe(false);
  });

  it("says when the agent works in Reticle's own browser, not in this tab", () => {
    const p = mount();
    p.start();
    p.agentAway(true);
    expect(capsule()).toContain("Reticle's browser");
    p.agentAway(false);
    expect(capsule()).not.toContain("Reticle's browser");
  });
});
