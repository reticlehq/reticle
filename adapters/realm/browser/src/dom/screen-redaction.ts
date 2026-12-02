import { isSensitiveField } from './a11y.js';

/**
 * Blur every private thing on the page while a run is recorded, so no frame ever holds it.
 *
 * The blur is applied in the page, by one attribute and one stylesheet, BEFORE the screencast
 * takes a frame. Blurring frames afterwards needs an image library and a second pass that can miss
 * a frame; blurring at the source cannot. Three layers (plan: "Private data on screen"):
 *
 * 1. Secrets typed into fields: `isSensitiveField`, the one rule the snapshot, the flow recorder and
 *    the observers already use.
 * 2. Private data the page shows: text that is an email, a payment card (Luhn), a phone number or an
 *    IBAN (mod 97). Detection misses things, so it is never the only control: layer 3 exists.
 * 3. Rules: CSS selectors a person or an admin gives (`.patient-name`).
 *
 * `start` answers how many elements each layer blurred, so a recording can say what it hid (rule 11).
 */

export const BLUR_ATTR = 'data-reticle-blur';
const STYLE_ATTR = 'data-reticle-blur-style';
const BLUR_CSS = `[${BLUR_ATTR}]{filter:blur(10px) !important}`;

export const RedactionLayer = {
  /** Secrets typed into fields. Not named "secrets": the transport scrubs a key that says secret. */
  FIELDS: 'fields',
  SHOWN: 'shown',
  RULES: 'rules',
} as const;
export type RedactionLayer = (typeof RedactionLayer)[keyof typeof RedactionLayer];
export type RedactionCounts = Record<RedactionLayer, number>;

export const ShownKind = {
  EMAIL: 'email',
  CARD: 'card',
  PHONE: 'phone',
  IBAN: 'iban',
} as const;
export type ShownKind = (typeof ShownKind)[keyof typeof ShownKind];

const EMAIL = /\b[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/i;
const CARD = /\b[2-6](?:[ -]?\d){12,18}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const PHONE_INTERNATIONAL = /(?<![\w+])\+\d[\d ().-]{6,18}\d(?!\w)/g;
const PHONE_NATIONAL = /(?<![\w(])\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/;
const MIN_PHONE_DIGITS = 8;
const SKIP_TEXT_IN = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

/** The Luhn checksum every payment card number carries. */
function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (1 === i % 2) {
      d *= 2;
      if (9 < d) {
        d -= 9;
      }
    }
    sum += d;
  }
  return 0 === sum % 10;
}

/** The ISO 13616 check: move the first four characters to the end, letters to numbers, mod 97. */
function ibanValid(text: string): boolean {
  const compact = text.replace(/ /g, '');
  const moved = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let rest = 0;
  for (const ch of moved) {
    const value = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const digit of value) {
      rest = (rest * 10 + Number(digit)) % 97;
    }
  }
  return 1 === rest;
}

const anyMatch = (pattern: RegExp, text: string, valid: (m: string) => boolean): boolean =>
  [...text.matchAll(pattern)].some((m) => valid(m[0]));

/** The kind of private data this text shows, or undefined for text that shows none. */
export function shownPrivateKind(text: string): ShownKind | undefined {
  if (EMAIL.test(text)) {
    return ShownKind.EMAIL;
  }
  if (anyMatch(IBAN, text, ibanValid)) {
    return ShownKind.IBAN;
  }
  if (anyMatch(CARD, text, (m) => luhnValid(m.replace(/\D/g, '')))) {
    return ShownKind.CARD;
  }
  if (
    anyMatch(PHONE_INTERNATIONAL, text, (m) => MIN_PHONE_DIGITS <= m.replace(/\D/g, '').length) ||
    PHONE_NATIONAL.test(text)
  ) {
    return ShownKind.PHONE;
  }
  return undefined;
}

export interface ScreenRedactionOptions {
  /** Layer 3: CSS selectors whose elements are always blurred. */
  rules?: readonly string[];
}

export class ScreenRedaction {
  readonly #rules: readonly string[];
  #doc: Document | undefined;
  #observer: MutationObserver | undefined;
  readonly #marked = new Map<Element, RedactionLayer>();

  constructor(options: ScreenRedactionOptions = {}) {
    this.#rules = options.rules ?? [];
  }

  /** Blur what is on the page now, and what appears later, until `stop`. */
  start(doc: Document): RedactionCounts {
    this.#doc = doc;
    const style = doc.createElement('style');
    style.setAttribute(STYLE_ATTR, '');
    style.textContent = BLUR_CSS;
    (doc.head ?? doc.documentElement).append(style);
    this.#scan(doc.body ?? doc.documentElement);
    this.#observer = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => {
          this.#scan(node);
        });
        if ('characterData' === record.type) {
          this.#scan(record.target);
        }
      }
    });
    this.#observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return this.counts();
  }

  /** How many elements each layer blurs now. */
  counts(): RedactionCounts {
    const counts: RedactionCounts = { fields: 0, shown: 0, rules: 0 };
    for (const layer of this.#marked.values()) {
      counts[layer] += 1;
    }
    return counts;
  }

  /** Take every blur away. Answers what was blurred at the end. */
  stop(): RedactionCounts {
    const counts = this.counts();
    this.#observer?.disconnect();
    this.#observer = undefined;
    for (const el of this.#marked.keys()) {
      el.removeAttribute(BLUR_ATTR);
    }
    this.#marked.clear();
    this.#doc?.querySelectorAll(`style[${STYLE_ATTR}]`).forEach((s) => {
      s.remove();
    });
    return counts;
  }

  #mark(el: Element, layer: RedactionLayer): void {
    if (this.#marked.has(el)) {
      return;
    }
    el.setAttribute(BLUR_ATTR, layer);
    this.#marked.set(el, layer);
  }

  #scan(root: Node): void {
    const doc = this.#doc;
    if (doc === undefined) {
      return;
    }
    if (3 === root.nodeType) {
      this.#scanText(root);
      return;
    }
    if (!(root instanceof Element)) {
      return;
    }
    for (const el of [root, ...root.querySelectorAll('input, textarea, select')]) {
      if (isSensitiveField(el)) {
        this.#mark(el, RedactionLayer.FIELDS);
      }
    }
    for (const rule of this.#rules) {
      for (const el of [root, ...root.querySelectorAll(rule)]) {
        if (el.matches(rule)) {
          this.#mark(el, RedactionLayer.RULES);
        }
      }
    }
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      this.#scanText(node);
    }
  }

  #scanText(node: Node): void {
    const parent = node.parentElement;
    if (null === parent || SKIP_TEXT_IN.has(parent.tagName)) {
      return;
    }
    // ponytail: the text's own element is blurred, so a value written straight into <body> blurs the
    // whole page. Safe, not useful; wrap such text in a span only if a real page shows it.
    if (shownPrivateKind(node.textContent ?? '') !== undefined) {
      this.#mark(parent, RedactionLayer.SHOWN);
    }
  }
}

function validSelector(rule: unknown): rule is string {
  if ('string' !== typeof rule) {
    return false;
  }
  try {
    document.createDocumentFragment().querySelector(rule);
    return true;
  } catch {
    return false;
  }
}

/** The page's one redaction while a run records. */
let current: ScreenRedaction | undefined;

/**
 * The `screen_redact` command: `{ on: true, rules? }` starts the blur (replacing one already on, so
 * rules never pile up), `{ on: false }` stops it. Answers the count per layer. A rule that is not a
 * string, or a selector the page cannot parse, is dropped: it would throw inside the scan.
 */
export function screenRedact(args: Record<string, unknown>): RedactionCounts {
  const before = current?.stop() ?? { fields: 0, shown: 0, rules: 0 };
  current = undefined;
  if (true !== args['on']) {
    return before;
  }
  const raw = args['rules'];
  const rules = Array.isArray(raw) ? raw.filter((r): r is string => validSelector(r)) : [];
  current = new ScreenRedaction({ rules });
  return current.start(document);
}
