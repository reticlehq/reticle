/**
 * The words of the `paste` action: its arguments, its default MIME type, and its refusals (#2285).
 *
 * Kept apart from `constants.ts`, which is at the 1000-line cap. The SDK and the server both read
 * it, so it has no zod. `PasteArgsSchema` in `messages.ts` is the zod side, for the server.
 */

/** The keys of `args` that a `paste` reads. */
export const PasteArg = {
  /** The data to paste. An empty string is valid: a person can paste an empty clipboard. */
  TEXT: 'text',
  /** The MIME type to put the data under, for example `text/html`. */
  TYPE: 'type',
} as const;
export type PasteArg = (typeof PasteArg)[keyof typeof PasteArg];

/**
 * The MIME type a paste uses when `args.type` is absent. It is also the only type that gets the
 * default insert: a browser puts plain text into a field, and markup only through the app's handler.
 */
export const DEFAULT_PASTE_TYPE = 'text/plain';

/**
 * Why a `paste` was refused before any event was sent.
 *
 * `TEXT_REQUIRED` starts with `paste requires a string `text``. The server's error recovery reads
 * that form as a malformed argument and tells the agent to fix the call.
 */
export const PasteRefusal = {
  TEXT_REQUIRED: "paste requires a string `text`. Pass it nested, as args: { text: '…' }.",
  TYPE_INVALID:
    'paste `type` must be a non-empty MIME type string, for example "text/plain" or "text/html".',
  /**
   * The engine has no `DataTransfer`, so a paste event cannot carry clipboard data. Every browser
   * has one. A paste event without data reaches the app's handler as an empty paste, and the
   * verdict would then be about a paste that nobody could make.
   */
  NO_DATA_TRANSFER:
    'cannot paste: this engine has no DataTransfer, so a paste event cannot carry clipboard data.',
} as const;
export type PasteRefusal = (typeof PasteRefusal)[keyof typeof PasteRefusal];
