import { ActKind } from '../driver.js';
import { UiRole } from '../ui-node.js';

/** The word a person uses for an action, where the realm's own word is not one. */
const SAID: Partial<Record<ActKind, string>> = {
  [ActKind.SET]: 'fill',
  [ActKind.RAISE]: 'focus',
  [ActKind.DBLCLICK]: 'double-click',
  [ActKind.RIGHTCLICK]: 'right-click',
  [ActKind.WINDOW]: 'arrange',
};

/**
 * What the panel says a step does. A key press says its key (`press Meta+l`), because the element
 * it goes to is only the window. Any other action names the element. A typed or set value is never
 * in it: it can be a password.
 */
export function stepLabel(
  kind: ActKind,
  role: string,
  name: string,
  value: string | undefined,
): string {
  if (ActKind.KEY === kind && value !== undefined && 0 < value.length) {
    return `press ${value}`;
  }
  if (ActKind.RAISE === kind && UiRole.APPLICATION === role) {
    return `bring ${name} to the front`;
  }
  const verb = SAID[kind] ?? kind;
  // A text field with no label has no name: no empty quotes on the screen.
  return 0 === name.length ? `${verb} ${role}` : `${verb} ${role} "${name}"`;
}
