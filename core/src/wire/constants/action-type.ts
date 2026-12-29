/**
 * The actions an agent can perform against a ref: the `action` of an `act` command.
 *
 * Kept apart from `constants.ts`, which is at the 1000-line cap. `constants.ts` re-exports it, so
 * every import of `ActionType` from there still works. The SDK reads it on first load, so this
 * file has no zod.
 */
export const ActionType = {
  CLICK: 'click',
  DBLCLICK: 'dblclick',
  HOVER: 'hover',
  FOCUS: 'focus',
  BLUR: 'blur',
  FILL: 'fill',
  TYPE: 'type',
  CLEAR: 'clear',
  SELECT: 'select',
  CHECK: 'check',
  UNCHECK: 'uncheck',
  SUBMIT: 'submit',
  PRESS: 'press',
  UPLOAD: 'upload',
  SCROLL_INTO_VIEW: 'scrollIntoView',
  /**
   * Scroll a container (or the document) by a delta, in either axis and EITHER DIRECTION.
   *
   * `scrollIntoView` puts a known element on screen; this is the gesture for looking around when you
   * do not know what you are looking for yet — back up to what scrolled past, or move sideways on a
   * wide table. Until now the only scroll available stepped DOWN, so a page could be walked in one
   * direction and never back, and `inspect` reported `scrollLeft`/`scrollWidth` that nothing could act on.
   */
  SCROLL: 'scroll',
  DRAG: 'drag',
  /**
   * Insert plain text into a contenteditable rich-text surface (Tiptap, ProseMirror, Quill, Slate,
   * Lexical). `fill` and `type` refuse rich-text surfaces because writing `textContent` or `value`
   * would desynchronise the editor's own model and report a false green. This action announces
   * `beforeinput` first — an editor that owns its input cancels it and applies the text to its
   * model — then runs `execCommand("insertText")`, the in-page equivalent of CDP
   * `Input.insertText`. If that command exists and fails, the action refuses instead of writing
   * the DOM. Where the engine has no native command (jsdom), it writes at the caret and dispatches
   * `input` with `inputType: "insertText"`. `valueChanged` reports the surface's text delta; on an
   * editor that took the text, `defaultPrevented: true` with `valueChanged: true` is the success
   * path. Args are { text }.
   * An EditContext surface (Monaco, CodeMirror 6) is REFUSED: a scripted `updateText()` fires no
   * `textupdate`, which is the event those editors update their model from, so the call would
   * report an edit the model never saw. Use `press` for a key until a real-browser proof exists.
   */
  INSERT_TEXT: 'insertText',
  /**
   * Paste clipboard data into an element: a cancelable `paste` event whose `clipboardData` holds
   * `args.text` under `args.type` (default `text/plain`). A spreadsheet grid reads tab-separated
   * text this way, and no other action could send it (#2285).
   *
   * The event goes to the focused element when it is inside the target. Otherwise the target is
   * focused first, as a person clicks a cell before they paste. A synthetic event runs no default
   * action, so when no handler cancels a `text/plain` paste, the action inserts the text at the
   * caret of an editable field or a contenteditable, as the browser does. The arguments and the
   * refusals are in `paste.ts`.
   */
  PASTE: 'paste',
  /**
   * A TOUCH tap: pointerdown(touch) → touchstart → touchend → pointerup → click.
   *
   * Not a click with another name. A handler bound to `touchstart`, or one that branches on
   * `event.pointerType`, never runs for a mouse click — so mobile-web behaviour, swipe/press
   * affordances and touch-only controls were undriveable. `args.holdMs` makes it a LONG PRESS, the
   * gesture behind context menus and reorder handles on touch.
   */
  TAP: 'tap',
  /**
   * Page zoom, as a fraction (1 = 100%).
   * Real browser zoom is not scriptable from inside the page, so this needs a driven browser and
   * REFUSES without one rather than faking it with CSS — see the note on `hover`, which refuses for
   * the same reason. A layout that breaks at 200% is a real and common defect; a CSS transform that
   * merely looks like zoom would report it caught while the layout viewport never changed.
   */
  ZOOM: 'zoom',
  /**
   * Arrange the window that holds the element: `args.arrange` is one of `WindowArrangement`, or
   * `args.frame` is `{ x, y, width, height }` in screen points from the top left of the main
   * display. The answer gives the frame of the window after the change.
   * Only a desktop realm can do it. A page cannot move or resize its own window, so the browser
   * SDK refuses it and does not pretend.
   */
  WINDOW: 'window',
} as const;
export type ActionType = (typeof ActionType)[keyof typeof ActionType];

/** The keys of `args` that describe the file of an `upload`. */
export const UploadArg = {
  /** A file on disk. Only the daemon can read it. It sends the bytes to the page as `CONTENT`. */
  PATH: 'path',
  /** The body of the file. An empty string is an empty file. */
  CONTENT: 'content',
  NAME: 'name',
  TYPE: 'type',
  /** True when `CONTENT` is base64. The daemon sets it. */
  BASE64: '__base64',
} as const;

/**
 * The key of `args` that holds the options of a recorded `select` when a person selected several, or
 * none. A replay selects only the one option in `value`.
 */
export const SELECT_VALUES_ARG = 'values';
