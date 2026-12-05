/**
 * What opened outside the page during an action: the act's answer names it in `left`, so the
 * agent's next call acts on it without a new look.
 */
export const HandoffKind = {
  /** A native file picker. Fill it with `upload` and no ref. */
  FILE_CHOOSER: 'file-chooser',
  /** A new window or tab. */
  POPUP: 'popup',
  /** A file the page downloaded, saved into the project. */
  DOWNLOAD: 'download',
} as const;
export type HandoffKind = (typeof HandoffKind)[keyof typeof HandoffKind];

/** Who opened it: the action just answered, or one before it (said on the next answer). */
export const HandoffBy = {
  THIS: 'The action',
  EARLIER: 'An earlier action',
} as const;
export type HandoffBy = (typeof HandoffBy)[keyof typeof HandoffBy];

/** What the agent does next after an action on `ref` opened a file picker. */
export const fileChooserNext = (ref: string, by: HandoffBy = HandoffBy.THIS): string =>
  `${by} opened a file picker. Fill it: reticle_act { ref: "${ref}", action: "upload", args: { path: "<file>" } }. While a picker is open, an upload fills it, whichever ref it names.`;

/** What the agent does next after an action opened a new window. */
export const popupNext = (
  url: string,
  sameSite: boolean,
  by: HandoffBy = HandoffBy.THIS,
): string =>
  sameSite
    ? `${by} opened a new window of this site at ${url}. Reticle does not drive it yet: acquire a lease on that URL to check it.`
    : `${by} opened a window of another site at ${url} (for example a sign-in). Reticle does not read it, as it reads no identity provider's page. Finish that step in a browser, or seed the session with seedStorage.`;

/** What the agent does next after an action downloaded a file. */
export const downloadNext = (path: string, by: HandoffBy = HandoffBy.THIS): string =>
  `${by} downloaded a file, saved at ${path}. Read it with the terminal realm, or open it in the app that reads it.`;

/** Said when a download did not finish in the time the action gives it. It goes on in the background. */
export const DOWNLOAD_NOT_FINISHED =
  'The download did not finish yet. It goes on, and is saved at the path when it ends.';
