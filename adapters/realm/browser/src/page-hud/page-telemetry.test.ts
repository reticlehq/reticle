/**
 * How a person uses the page's control panel, as control names only (telemetry contract, rule 12).
 *
 * The old page HUD named each press from its `data-reticle-*` attribute. The 4.0 panel names its
 * controls with `data-hud-act`, so on the page every press, every page view and the sign-in ask
 * went unreported: HUD use would have read as zero from 4.0 on, with nobody using it less.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HudPanel, HudPromptSurface, HudToggle, HudView, type HudUseData } from '@reticlehq/core';
import { isHudControl } from '@reticlehq/core/hud';
import { CapsuleAct } from '../hud/capsule.js';
import { Hud } from '../hud/hud.js';
import { HudPlace } from '../hud/hud-root.js';
import { HudRealm, HudTab } from '../hud/hud-state.js';
import { HudSetting, PanelAct } from '../hud/hud-views.js';
import { installPanelTelemetry, panelControlId } from './page-telemetry.js';

let hud: Hud | undefined;
let stop: (() => void) | undefined;
const sent: HudUseData[] = [];
afterEach(() => {
  stop?.();
  hud?.destroy();
  hud = undefined;
  sent.length = 0;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function mounted(): Hud {
  hud = new Hud({ realm: HudRealm.PAGE, place: HudPlace.RIGHT, now: () => 1, emit: () => {} });
  hud.mount();
  const root = hud.root;
  if (root !== undefined) {
    stop = installPanelTelemetry(root, (use) => sent.push(use));
  }
  return hud;
}
const click = (sel: string) => document.querySelector<HTMLElement>(sel)?.click();

describe('the page control panel reports its use', () => {
  it('names a press by the control', async () => {
    const h = mounted();
    h.dispatch({ type: 'step', text: 'click button "Add"', now: 1 });
    click('[data-hud-act="pause"]');
    await settle();
    expect(sent).toContainEqual({ control: 'panel.pause' });
  });

  it('reports each tab as the page it stands for', async () => {
    mounted();
    click('[data-hud-act="panel"]');
    await settle();
    expect(sent).toContainEqual({ view: HudView.EXPANDED, panel: HudPanel.CHAT });
    click('[data-hud-act="tab"][data-hud-tab="settings"]');
    await settle();
    expect(sent).toContainEqual({ control: 'panel-tab.settings' });
    expect(sent).toContainEqual({ view: HudView.EXPANDED, panel: HudPanel.SETTINGS });
    click('[data-hud-act="tab"][data-hud-tab="impact"]');
    await settle();
    expect(sent).toContainEqual({ view: HudView.EXPANDED, panel: HudPanel.REPORT });
  });

  it('says where a switch landed', async () => {
    mounted();
    click('[data-hud-act="panel"]');
    click('[data-hud-act="tab"][data-hud-tab="settings"]');
    click('[data-hud-act="setting"][data-hud-value="reduceMotion"]');
    await settle();
    expect(sent).toContainEqual({ control: 'panel-setting.reduceMotion', toggle: HudToggle.ON });
  });

  it('counts the sign-in ask once, when Settings shows it', async () => {
    const h = mounted();
    h.dispatch({
      type: 'impact',
      impact: {
        passed: 0,
        failed: 0,
        unknown: 0,
        days: [],
        defects: [],
        account: { signedIn: false },
      },
    });
    click('[data-hud-act="panel"]');
    click('[data-hud-act="tab"][data-hud-tab="settings"]');
    await settle();
    click('[data-hud-act="tab"][data-hud-tab="now"]');
    click('[data-hud-act="tab"][data-hud-tab="settings"]');
    await settle();
    expect(sent.filter((u) => HudPromptSurface.PANEL === u.prompt)).toHaveLength(1);
  });

  // The guard: a control added to the panel without an id core accepts would go unreported.
  it('has an id core accepts for every control of the panel', () => {
    const acts = [...Object.values(CapsuleAct), ...Object.values(PanelAct)].filter(
      (a) => PanelAct.TAB !== a && PanelAct.SETTING !== a,
    );
    const ids = [
      ...acts.map((a) => panelControlId(a)),
      ...Object.values(HudTab).map((t) => panelControlId(PanelAct.TAB, t)),
      ...Object.values(HudSetting).map((k) => panelControlId(PanelAct.SETTING, k)),
    ];
    expect(ids.filter((id) => !isHudControl(id))).toEqual([]);
  });
});
