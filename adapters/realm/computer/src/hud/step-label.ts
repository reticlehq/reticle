import { ActKind } from '../driver.js';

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
  // A text field with no label has no name: no empty quotes on the screen.
  return 0 === name.length ? `${kind} ${role}` : `${kind} ${role} "${name}"`;
}
