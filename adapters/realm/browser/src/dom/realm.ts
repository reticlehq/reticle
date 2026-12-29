/**
 * Cross-realm type tests.
 *
 * `instanceof` compares against ONE realm's constructor. An element inside a same-origin `<iframe>`
 * lives in that document's realm, so `frameButton instanceof HTMLElement` — evaluated with the top
 * window's `HTMLElement` — is FALSE for a perfectly ordinary button.
 *
 * That is not theoretical. Once `query` learned to descend into same-origin frames, it returned the
 * frame's button correctly and `act` then rejected the ref with "is not an HTMLElement": found, and
 * unusable. A find you cannot act on is worse than a miss, because it reads as a product bug in the
 * app rather than in the tool.
 *
 * These resolve the constructor from the NODE's own document instead, so an element is measured
 * against its own realm. Same-realm nodes behave exactly as `instanceof` did.
 */

interface RealmGlobals {
  readonly [name: string]: unknown;
}

/** A window with the globals of its own realm: the page's, or a same-origin frame's. */
export type Realm = Window & typeof globalThis;

/** The platform classes an app can hand a patched transport, from its own realm or another. */
interface PlatformTypes {
  ArrayBuffer: ArrayBuffer;
  FormData: FormData;
  Request: Request;
  URL: URL;
  URLSearchParams: URLSearchParams;
}

/**
 * `value instanceof <name>`, true for an instance from ANY realm.
 *
 * These have no owner document to read a realm from, so another realm's instance is recognised by
 * the class name the platform puts on its prototype.
 */
export function isPlatform<K extends keyof PlatformTypes>(
  value: unknown,
  name: K,
): value is PlatformTypes[K] {
  const ctor: unknown = (globalThis as unknown as RealmGlobals)[name];
  if ('function' === typeof ctor && value instanceof (ctor as new () => unknown)) {
    return true;
  }
  return `[object ${name}]` === Object.prototype.toString.call(value);
}

/** The constructor named `name` in the realm that owns `node`, or undefined if there isn't one. */
function ctorIn(node: unknown, name: string): unknown {
  if (null === node || typeof node !== 'object') {
    return undefined;
  }
  // A Document owns itself; every other node reports an ownerDocument.
  const doc = (node as Node).ownerDocument ?? (node as Node);
  const view: unknown = (doc as Document).defaultView;
  if (null === view || view === undefined) {
    return undefined;
  }
  return (view as unknown as RealmGlobals)[name];
}

/**
 * `node instanceof <name>`, evaluated in the node's own realm.
 *
 * Falls back to the ambient constructor when the node has no view — a detached document, or a jsdom
 * fragment — so behaviour outside a browser is unchanged.
 */
function isIn<T>(node: unknown, name: string, ambient: unknown): node is T {
  const ctor = ctorIn(node, name) ?? ambient;
  return 'function' === typeof ctor && node instanceof (ctor as new () => unknown);
}

export const isElement = (n: unknown): n is Element =>
  isIn<Element>(n, 'Element', 'undefined' === typeof Element ? undefined : Element);

export const isImage = (n: unknown): n is HTMLImageElement =>
  isIn<HTMLImageElement>(
    n,
    'HTMLImageElement',
    'undefined' === typeof HTMLImageElement ? undefined : HTMLImageElement,
  );

export const isHtmlElement = (n: unknown): n is HTMLElement =>
  isIn<HTMLElement>(n, 'HTMLElement', 'undefined' === typeof HTMLElement ? undefined : HTMLElement);

export const isSvgElement = (n: unknown): n is SVGElement =>
  isIn<SVGElement>(n, 'SVGElement', 'undefined' === typeof SVGElement ? undefined : SVGElement);

/** What an action can drive: any HTML element, or an SVG shape (a chart slice, a map region, an icon). */
export type ActionTarget = HTMLElement | SVGElement;

export const isActionTarget = (n: unknown): n is ActionTarget =>
  isHtmlElement(n) || isSvgElement(n);

export const isInput = (n: unknown): n is HTMLInputElement =>
  isIn<HTMLInputElement>(
    n,
    'HTMLInputElement',
    'undefined' === typeof HTMLInputElement ? undefined : HTMLInputElement,
  );

export const isTextArea = (n: unknown): n is HTMLTextAreaElement =>
  isIn<HTMLTextAreaElement>(
    n,
    'HTMLTextAreaElement',
    'undefined' === typeof HTMLTextAreaElement ? undefined : HTMLTextAreaElement,
  );

export const isSelect = (n: unknown): n is HTMLSelectElement =>
  isIn<HTMLSelectElement>(
    n,
    'HTMLSelectElement',
    'undefined' === typeof HTMLSelectElement ? undefined : HTMLSelectElement,
  );

export const isButton = (n: unknown): n is HTMLButtonElement =>
  isIn<HTMLButtonElement>(
    n,
    'HTMLButtonElement',
    'undefined' === typeof HTMLButtonElement ? undefined : HTMLButtonElement,
  );

export const isMeter = (n: unknown): n is HTMLMeterElement =>
  isIn<HTMLMeterElement>(
    n,
    'HTMLMeterElement',
    'undefined' === typeof HTMLMeterElement ? undefined : HTMLMeterElement,
  );

export const isOutput = (n: unknown): n is HTMLOutputElement =>
  isIn<HTMLOutputElement>(
    n,
    'HTMLOutputElement',
    'undefined' === typeof HTMLOutputElement ? undefined : HTMLOutputElement,
  );

export const isProgress = (n: unknown): n is HTMLProgressElement =>
  isIn<HTMLProgressElement>(
    n,
    'HTMLProgressElement',
    'undefined' === typeof HTMLProgressElement ? undefined : HTMLProgressElement,
  );

export const isForm = (n: unknown): n is HTMLFormElement =>
  isIn<HTMLFormElement>(
    n,
    'HTMLFormElement',
    'undefined' === typeof HTMLFormElement ? undefined : HTMLFormElement,
  );

export const isLabel = (n: unknown): n is HTMLLabelElement =>
  isIn<HTMLLabelElement>(
    n,
    'HTMLLabelElement',
    'undefined' === typeof HTMLLabelElement ? undefined : HTMLLabelElement,
  );

export const isOption = (n: unknown): n is HTMLOptionElement =>
  isIn<HTMLOptionElement>(
    n,
    'HTMLOptionElement',
    'undefined' === typeof HTMLOptionElement ? undefined : HTMLOptionElement,
  );

/** An `<iframe>`, or a `<frame>` of a frameset page: both hold a document of their own. */
export const isFrame = (n: unknown): n is HTMLIFrameElement | HTMLFrameElement =>
  isIn<HTMLIFrameElement>(
    n,
    'HTMLIFrameElement',
    'undefined' === typeof HTMLIFrameElement ? undefined : HTMLIFrameElement,
  ) ||
  isIn<HTMLFrameElement>(
    n,
    'HTMLFrameElement',
    'undefined' === typeof HTMLFrameElement ? undefined : HTMLFrameElement,
  );

/**
 * The prototype whose native value setter drives `el` — React and friends install their own accessor
 * on the instance, so a value write has to go through the prototype's. It must come from the
 * ELEMENT's realm for the same reason as above.
 */
export function valuePrototypeOf(el: Element): object | undefined {
  const name = isTextArea(el) ? 'HTMLTextAreaElement' : 'HTMLInputElement';
  const ctor = ctorIn(el, name);
  if (typeof ctor !== 'function') {
    return undefined;
  }
  const proto: unknown = (ctor as { prototype?: unknown }).prototype;
  return 'object' === typeof proto && proto !== null ? proto : undefined;
}
