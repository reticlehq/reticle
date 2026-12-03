/**
 * How a person uses the page's control panel, as control names only (telemetry contract, rule 12).
 *
 * The old page HUD named each press from its `data-reticle-*` attribute (`../presenter/hud-telemetry.ts`).
 * The 4.0 panel names its controls with `data-hud-act`, so this reads that: a press is
 * `panel.<act>`, a tab `panel-tab.<tab>`, a setting switch `panel-setting.<key>` with where it
 * landed. Each tab is reported as the page it stands for, so a chart of HUD pages reads the same
 * across 4.0. Nothing here reads text, a flow name or a URL. A metric never changes behaviour.
 */
import { isHudControl } from '@reticlehq/core/hud';
import { HudPanel, HudPromptSurface, HudToggle, HudView, type HudUseData } from '@reticlehq/core';
import { nativeSetTimeout } from '@/timers/native/native-timers.js';
import { HudTab } from '../hud/hud-state.js';
import { HUD_ACT_ATTR, HUD_TAB_ATTR, HUD_VALUE_ATTR, PanelAct } from '../hud/hud-views.js';

/** The page each tab stands for: the old page with the same job. */
const TAB_PANEL: Record<HudTab, HudPanel> = {
  [HudTab.NOW]: HudPanel.CHAT,
  [HudTab.ACTIVITY]: HudPanel.CHAT,
  [HudTab.IMPACT]: HudPanel.REPORT,
  [HudTab.MEMORY]: HudPanel.FLOWS,
  [HudTab.SETTINGS]: HudPanel.SETTINGS,
};
const PREFIX = { ACT: 'panel', TAB: 'panel-tab', SETTING: 'panel-setting' } as const;
const SIGN_IN = `[${HUD_ACT_ATTR}="${PanelAct.SIGN_IN}"]`;

/** The control id of a press: the act, with the tab or the setting it carries. */
export function panelControlId(act: string, key?: string | null): string {
  if (PanelAct.TAB === act) {
    return `${PREFIX.TAB}.${key ?? ''}`;
  }
  if (PanelAct.SETTING === act) {
    return `${PREFIX.SETTING}.${key ?? ''}`;
  }
  return `${PREFIX.ACT}.${act}`;
}

function isTab(value: string | null | undefined): value is HudTab {
  return (Object.values(HudTab) as (string | null | undefined)[]).includes(value);
}

/** Where the panel is: closed, or open on a tab. */
function viewOf(root: Element): { view: HudView; panel: HudPanel } {
  const tab = root.querySelector('.rh-body')?.getAttribute('data-tab');
  if (!isTab(tab)) {
    return { view: HudView.COLLAPSED, panel: HudPanel.NONE };
  }
  return { view: HudView.EXPANDED, panel: TAB_PANEL[tab] };
}

/** Start reporting. Returns the teardown. */
export function installPanelTelemetry(
  root: Element,
  report: (use: HudUseData) => void,
): () => void {
  const send = (use: HudUseData): void => {
    try {
      report(use);
    } catch {
      // a metric may never change behaviour
    }
  };
  const onPress = (event: Event): void => {
    const el = event.target instanceof Element ? event.target.closest(`[${HUD_ACT_ATTR}]`) : null;
    const act = el?.getAttribute(HUD_ACT_ATTR);
    if (null === el || undefined === el || null === act || undefined === act) {
      return;
    }
    const key =
      PanelAct.TAB === act ? el.getAttribute(HUD_TAB_ATTR) : el.getAttribute(HUD_VALUE_ATTR);
    const control = panelControlId(act, key);
    if (!isHudControl(control)) {
      return;
    }
    if ('switch' !== el.getAttribute('role')) {
      send({ control });
      return;
    }
    // The panel draws the switch again after the press: read the state it landed in.
    nativeSetTimeout(() => {
      const now = root.querySelector(
        `[${HUD_ACT_ATTR}="${act}"][${HUD_VALUE_ATTR}="${key ?? ''}"]`,
      );
      const on = 'true' === (now ?? el).getAttribute('aria-checked');
      send({ control, toggle: on ? HudToggle.ON : HudToggle.OFF });
    }, 0);
  };
  let last = '';
  let prompted = false;
  const onChange = (): void => {
    const now = viewOf(root);
    const key = `${now.view}/${now.panel}`;
    if (key !== last) {
      last = key;
      send(now);
    }
    if (!prompted && null !== root.querySelector(SIGN_IN)) {
      prompted = true;
      send({ prompt: HudPromptSurface.PANEL });
    }
  };
  root.addEventListener('click', onPress, true);
  const observer = new MutationObserver(onChange);
  observer.observe(root, { subtree: true, childList: true, attributes: true });
  onChange();
  return () => {
    root.removeEventListener('click', onPress, true);
    observer.disconnect();
  };
}
