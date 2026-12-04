/**
 * What opened outside the page during an action: the act's answer names it in `left`, so the
 * agent's next call acts on it without a new look.
 */
export const HandoffKind = {
  /** A native file picker. Fill it with `upload` and no ref. */
  FILE_CHOOSER: 'file-chooser',
} as const;
export type HandoffKind = (typeof HandoffKind)[keyof typeof HandoffKind];

/** What the agent does next after an action on `ref` opened a file picker. */
export const fileChooserNext = (ref: string): string =>
  `The action opened a file picker. Fill it: reticle_act { ref: "${ref}", action: "upload", args: { path: "<file>" } }. While a picker is open, an upload fills it, whichever ref it names.`;
