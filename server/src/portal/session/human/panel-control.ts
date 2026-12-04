/**
 * What the person did on the control panel, given to the session it is for.
 *
 * The panel is not a session (an extra session would make an agent's calls that name no session
 * ambiguous), so it names the session it acts on. An answer goes to the session that asked, whatever
 * the panel names: the agent reads that session's inbox.
 */
import { HumanControlKind, type HumanControlData } from '@reticlehq/core';
import { OWN_ASK_OWNER, answerOwnAsk, askOwner } from './ask-owners.js';

interface Target {
  id: string;
  applyHumanControl(data: HumanControlData): void;
}

export type PanelControlResult =
  { applied: true; sessionId: string } | { applied: false; reason: string };

export const PANEL_CONTROL_NO_SESSION =
  'No session to give this to: name the session (sessionId), or answer an ask Reticle knows.';

export function routePanelControl(
  sessions: Iterable<Target>,
  control: HumanControlData,
  sessionId: string | undefined,
): PanelControlResult {
  if (answerOwnAsk(control)) {
    return { applied: true, sessionId: OWN_ASK_OWNER };
  }
  const asked =
    HumanControlKind.ANSWER === control.kind && control.askId !== undefined
      ? askOwner(control.askId)
      : undefined;
  const id = asked ?? sessionId;
  const target = id === undefined ? undefined : [...sessions].find((s) => s.id === id);
  if (target === undefined) {
    return { applied: false, reason: PANEL_CONTROL_NO_SESSION };
  }
  target.applyHumanControl(control);
  return { applied: true, sessionId: target.id };
}
