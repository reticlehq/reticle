// Whether the page blurs private data for a recording now. Set by the SCREEN_REDACT command, read
// by the capsule's REC chip. A module of its own so the presenter never loads the blur code, which
// is imported lazily: most pages are never recorded.
let redacting = false;

export function setRedacting(on: boolean): void {
  redacting = on;
}

export function isRedacting(): boolean {
  return redacting;
}
