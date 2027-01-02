/**
 * The page, drawn by the page: the `rendered` step screenshot.
 *
 * A tab nobody launched through CDP has no screenshotter, and every step still owes a picture. So
 * the SDK clones the document, inlines what it can read of the styles, and draws it through an SVG
 * `foreignObject` onto a canvas. It is an approximation and is labelled one: cross-origin images,
 * fonts and stylesheets can be missing, and a shadow root or a canvas's own pixels do not survive a
 * clone. A same-origin frame is drawn from its own document. A frame the page cannot read is drawn
 * as a labelled box and named in the answer.
 *
 * Lazy-loaded by the command registry, so a page pays for this only when a capture is asked of it.
 *
 * Privacy is decided HERE, before a pixel exists: the image leaves the machine with its run. A
 * password field, and any field whose name says it holds a secret, is drawn as a row of dots.
 */
import { isSensitiveKey, STEP_SCREENSHOT } from '@reticlehq/core/page';
import { RETICLE_OVERLAY } from './dom-ignore.js';
import { UNDRAWN_FRAME_TOKENS } from './render-page-tokens.js';
import {
  isActionTarget,
  isFrame,
  isHtmlElement,
  isImage,
  isInput,
  isOption,
  isTextArea,
} from './realm.js';
import { errorText } from '@/util/error-text.js';

/** What a masked field shows instead of its value. */
export const MASK = '••••••••';

/**
 * Most base64 the answer may carry. The transport caps one message's text near 256K characters
 * across every string in it; this leaves room for the rest of the envelope.
 */
const BUDGET_CHARS = 240_000;
/** Each string stays under the transport's per-string cap, or it arrives cut and undecodable. */
const CHUNK_CHARS = 60_000;
/** Each retry over budget draws this much smaller. */
const SHRINK = 0.75;
const MAX_ATTEMPTS = 4;
/** A page whose SVG image never loads has failed to render; it must not hang the capture. */
const LOAD_TIMEOUT_MS = 5_000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const FALLBACK_BACKGROUND = '#ffffff';
const JPEG_MIME = 'image/jpeg';
const DATA_URL_PREFIX = /^data:[^,]*,/;
/** Frames inside frames, bounded: each level encodes the one below it again. */
const FRAME_DEPTH_MAX = 3;
/** Most frames the answer names, and the most of a frame's own label it repeats. */
const UNDRAWN_MAX = 20;
const FRAME_LABEL_MAX = 80;
/** The words on the box of a frame that was not drawn, and in the answer. */
const UndrawnText = {
  NOTE: 'Frame not drawn',
  UNNAMED: 'unnamed frame',
  MORE: 'more',
} as const;
/**
 * Characters the encoded frames of one capture may add to its SVG. Larger than the image budget: a
 * frame carries its own stylesheets, and the encoded text of one CSS framework is over that budget.
 */
const FRAMES_BUDGET_CHARS = 2_000_000;

export type RenderResult =
  | {
      ok: true;
      width: number;
      height: number;
      chunks: string[];
      /** The visible frames the image shows as a labelled box, because the page cannot read them. */
      undrawnFrames?: string[];
    }
  | { ok: false; reason: string };

/** What one capture shares between the page and the frames inside it. */
export interface RenderPass {
  /** How many frames this document is inside. */
  depth: number;
  /** Characters of image data the capture may still inline. */
  remaining: number;
  /** Characters of encoded frames the capture may still add. */
  framesRemaining: number;
  /** Visible frames that could not be drawn. */
  undrawn: string[];
}

export function newPass(): RenderPass {
  return {
    depth: 0,
    remaining: BUDGET_CHARS,
    framesRemaining: FRAMES_BUDGET_CHARS,
    undrawn: [],
  };
}

/** A field whose value is a secret: by type, or by what its name, id or autocomplete says. */
function isSecretField(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  if (isInput(el) && 'password' === el.type) {
    return true;
  }
  return [el.name, el.id, el.getAttribute('autocomplete') ?? ''].some(
    (key) => key.length > 0 && isSensitiveKey(key),
  );
}

/** Read only pixels the page already has. A redirect can still taint the canvas. */
function imageUrl(img: HTMLImageElement, remaining: number): string | undefined {
  const { naturalWidth, naturalHeight } = img;
  const src = img.currentSrc || img.src;
  if (!img.complete || !naturalWidth || !naturalHeight || !src || remaining <= 0) {
    return undefined;
  }
  try {
    if (src.startsWith('data:image/')) {
      return src.length <= remaining ? src : undefined;
    }
    const doc = img.ownerDocument;
    const origin = new URL(src).origin;
    if ('null' === origin || origin !== doc.location.origin) {
      return undefined;
    }
    const canvas = doc.createElement('canvas');
    const scale = Math.min(1, STEP_SCREENSHOT.MAX_SIDE_PX / Math.max(naturalWidth, naturalHeight));
    canvas.width = Math.max(1, Math.round(naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (null === context) {
      return undefined;
    }
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL();
    return url.startsWith('data:image/') && url.length <= remaining ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Keep the live box even if the image cannot be drawn. Return the number of characters used. */
function inlineImage(img: HTMLImageElement, copy: HTMLImageElement, remaining: number): number {
  copy.removeAttribute('srcset');
  copy.removeAttribute('loading');
  const url = imageUrl(img, remaining);
  if (url !== undefined) {
    copy.src = url;
    if (Math.max(img.naturalWidth, img.naturalHeight) > STEP_SCREENSHOT.MAX_SIDE_PX) {
      // The picture was shrunk to fit; keep the box the page laid out.
      copy.width = img.width;
      copy.height = img.height;
    }
    return url.length;
  }
  copy.removeAttribute('src');
  copy.style.setProperty('visibility', 'hidden', 'important');
  copy.width = img.width;
  copy.height = img.height;
  return 0;
}

/** The `translate` the page already gives an element, as pixels, or undefined when it is not plain pixels. */
function liveTranslate(el: Element): [number, number, string] | undefined {
  const value = el.ownerDocument.defaultView?.getComputedStyle(el).translate ?? '';
  if ('' === value || 'none' === value) {
    return [0, 0, ''];
  }
  const parts = value.split(/\s+/);
  if (parts.length > 3 || !parts.every((part) => part.endsWith('px'))) {
    return undefined;
  }
  const [x, y, z] = parts.map((part) => parseFloat(part));
  return [x ?? 0, y ?? 0, undefined === z ? '' : ` ${String(z)}px`];
}

/**
 * Scroll offsets do not survive serialization. Move the contents and keep the clipping box still.
 * A child keeps the `translate` it already has, and an inline child becomes inline-block because
 * `translate` does not apply to a plain inline box.
 */
function carryScroll(from: Element, to: Element, twins: ReadonlyMap<Element, Element>): void {
  const { scrollLeft, scrollTop } = from;
  if (
    (!scrollLeft && !scrollTop) ||
    from === from.ownerDocument.scrollingElement ||
    !isHtmlElement(to) ||
    isTextArea(to) ||
    isInput(to)
  ) {
    return;
  }
  const own = `${String(-scrollLeft)}px ${String(-scrollTop)}px`;
  const live = new Map<Element, Element>();
  for (const child of Array.from(from.children)) {
    const twin = twins.get(child);
    if (twin?.parentNode === to) {
      live.set(twin, child);
    }
  }
  for (const node of Array.from(to.childNodes)) {
    if (isActionTarget(node)) {
      const child = live.get(node);
      const base: [number, number, string] | undefined =
        child === undefined ? [0, 0, ''] : liveTranslate(child);
      const offset =
        base === undefined
          ? own
          : `${String(base[0] - scrollLeft)}px ${String(base[1] - scrollTop)}px${base[2]}`;
      node.style.setProperty('translate', offset, 'important');
      if (
        child !== undefined &&
        isHtmlElement(node) &&
        'inline' === child.ownerDocument.defaultView?.getComputedStyle(child).display
      ) {
        node.style.setProperty('display', 'inline-block', 'important');
      }
    } else if (Node.TEXT_NODE === node.nodeType && (node.textContent ?? '').trim().length > 0) {
      const span = to.ownerDocument.createElement('span');
      span.style.display = 'inline-block';
      span.style.translate = own;
      node.replaceWith(span);
      span.append(node);
    }
  }
}

/**
 * Carry the live state a clone loses into attributes the serializer keeps.
 *
 * `cloneNode` copies attributes, not properties: a typed value, a ticked box and a chosen option are
 * all properties, so a clone draws the form as it was first served.
 */
function carryState(from: Element, to: Element, twins: ReadonlyMap<Element, Element>): void {
  carryScroll(from, to, twins);
  if (isInput(from) || isTextArea(from)) {
    const value = isSecretField(from) && from.value.length > 0 ? MASK : from.value;
    if (isTextArea(from)) {
      to.textContent = value;
    } else {
      to.setAttribute('value', value);
    }
  }
  if (isInput(from)) {
    if (from.checked) {
      to.setAttribute('checked', '');
    } else {
      to.removeAttribute('checked');
    }
  }
  if (isOption(from)) {
    if (from.selected) {
      to.setAttribute('selected', '');
    } else {
      to.removeAttribute('selected');
    }
  }
}

/** Keyframe keys that are not CSS properties. */
const NOT_A_PROPERTY = new Set(['offset', 'easing', 'composite', 'computedOffset']);

/**
 * Write the frame the page shows now onto the clone, and stop its motion there.
 *
 * An SVG image starts every animation again at its first keyframe, so a row that fades in from
 * `opacity: 0` is drawn blank. Each animated property gets its current computed value inline.
 */
function freezeMotion(from: Element, to: Element, animations: readonly Animation[]): void {
  const view = from.ownerDocument.defaultView;
  if (null === view || !isActionTarget(to)) {
    return;
  }
  const computed = view.getComputedStyle(from);
  for (const animation of animations) {
    const effect = animation.effect as KeyframeEffect | null;
    for (const frame of effect?.getKeyframes() ?? []) {
      for (const key of Object.keys(frame)) {
        if (NOT_A_PROPERTY.has(key)) {
          continue;
        }
        const name = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
        to.style.setProperty(name, computed.getPropertyValue(name));
      }
    }
  }
  to.style.setProperty('animation', 'none');
  to.style.setProperty('transition', 'none');
}

/** Every element that has an animation now, with its animations. One call, not one per element. */
function animationsByElement(doc: Document): Map<Element, Animation[]> {
  const byElement = new Map<Element, Animation[]>();
  if (typeof doc.getAnimations !== 'function') {
    return byElement;
  }
  for (const animation of doc.getAnimations()) {
    const target = (animation.effect as KeyframeEffect | null)?.target ?? null;
    if (null === target) {
      continue;
    }
    byElement.set(target, [...(byElement.get(target) ?? []), animation]);
  }
  return byElement;
}

/** Above everything the page can stack: the top layer draws over every z-index. */
const TOP_Z_INDEX = '2147483647';
/** The pseudo-classes of an element the browser draws in the top layer. */
const TOP_LAYER = [':modal', ':popover-open'];
const BACKDROP = '::backdrop';

/**
 * Is this element in the top layer: a dialog opened with `showModal()`, or an open popover?
 *
 * A clone keeps the `open` attribute but not the top layer, so the dialog is drawn where it sits in
 * the tree: not centred, with no backdrop, and under any overlay that stacks above its ancestors.
 */
function inTopLayer(el: Element): boolean {
  return TOP_LAYER.some((pseudo) => {
    try {
      return el.matches(pseudo);
    } catch {
      // An engine that does not know the pseudo-class has no top layer of that kind.
      return false;
    }
  });
}

/**
 * Write every computed property of `from` inline on `to`. A top-layer twin moves to the end of the
 * body, so the selectors and inherited values that styled it in place no longer reach it.
 */
function inlineComputed(view: Window, from: Element, to: Element, pseudo?: string): void {
  if (!isActionTarget(to)) {
    return;
  }
  const computed = view.getComputedStyle(from, pseudo);
  for (const name of Array.from(computed)) {
    to.style.setProperty(name, computed.getPropertyValue(name));
  }
  // The computed values are the frame the page shows now. A running animation would start again.
  to.style.setProperty('animation', 'none');
  to.style.setProperty('transition', 'none');
}

/**
 * Draw the top layer on top. Each top-layer element's twin, styled as the page shows it now, moves
 * into a box that draws its `::backdrop` over the whole viewport, above everything else. Returns the
 * boxes, in document order, for the caller to put at the end of the clone.
 */
function liftTopLayer(doc: Document, pairs: ReadonlyArray<readonly [Element, Element]>): Element[] {
  const view = doc.defaultView;
  const lifted: Element[] = [];
  if (null === view) {
    return lifted;
  }
  const byLive = new Map(pairs);
  for (const [el, twin] of pairs) {
    if (!inTopLayer(el)) {
      continue;
    }
    const host = twin.ownerDocument.createElement('div');
    inlineComputed(view, el, host, BACKDROP);
    host.style.setProperty('position', 'fixed');
    host.style.setProperty('inset', '0');
    host.style.setProperty('z-index', TOP_Z_INDEX);
    inlineComputed(view, el, twin);
    el.querySelectorAll('*').forEach((child) => {
      const copy = byLive.get(child);
      if (copy !== undefined) {
        inlineComputed(view, child, copy);
      }
    });
    if (isActionTarget(twin)) {
      twin.style.setProperty('position', 'fixed');
      twin.style.setProperty('z-index', TOP_Z_INDEX);
    }
    host.append(twin);
    lifted.push(host);
  }
  return lifted;
}

/** Every stylesheet the page can read, as text. A cross-origin sheet throws and is left out. */
function readableCss(doc: Document): string {
  const sheets = [...Array.from(doc.styleSheets), ...(doc.adoptedStyleSheets ?? [])];
  const parts: string[] = [];
  for (const sheet of sheets) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        parts.push(rule.cssText);
      }
    } catch {
      // Cross-origin: the browser will not let the page read it, so the image goes without it.
    }
  }
  return parts.join('\n');
}

/**
 * Move the clone so the image shows the viewport, not the top of the document: the same frame a
 * browser screenshot takes.
 *
 * A relative offset, not a transform. A transform on the root makes the root the box that a fixed
 * element fills, so a full-screen overlay was drawn only as tall as the content: a thin band (#2433).
 */
function showViewport(doc: Document, clone: HTMLElement): void {
  const view = doc.defaultView;
  clone.style.setProperty('position', 'relative');
  clone.style.setProperty('left', `${String(-(view?.scrollX ?? 0))}px`);
  clone.style.setProperty('top', `${String(-(view?.scrollY ?? 0))}px`);
}

/** The SVG that draws one document at the size of its viewport. */
function svgOf(root: Element, width: number, height: number, background?: string): string {
  const fill =
    background === undefined ? '' : `<rect width="100%" height="100%" fill="${background}"/>`;
  return (
    `<svg xmlns="${SVG_NS}" width="${String(width)}" height="${String(height)}">${fill}` +
    '<foreignObject x="0" y="0" width="100%" height="100%">' +
    `${new XMLSerializer().serializeToString(root)}</foreignObject></svg>`
  );
}

const svgUrl = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** How the answer names a frame. No path or query: an embed's address can carry a token. */
function frameName(frame: HTMLIFrameElement | HTMLFrameElement): string {
  const label = (frame.title || frame.id).trim().slice(0, FRAME_LABEL_MAX);
  let origin = '';
  try {
    origin = new URL(frame.src).origin;
  } catch {
    // No address, or not one a URL can hold: the label is all there is.
  }
  const where = 'null' === origin ? '' : origin;
  return label && where ? `${label} (${where})` : label || where || UndrawnText.UNNAMED;
}

/** Is this element, or one it sits in, at opacity 0? */
function isTransparent(el: Element, view: Window): boolean {
  for (let node: Element | null = el; null !== node; node = node.parentElement) {
    if (0 === Number.parseFloat(view.getComputedStyle(node).opacity)) {
      return true;
    }
  }
  return false;
}

/**
 * Does any part of this frame show in its own document's viewport? `aria-hidden` does not count: it
 * hides a frame from a screen reader, not from the picture.
 */
function showsInViewport(frame: Element): boolean {
  const view = frame.ownerDocument.defaultView;
  const box = frame.getBoundingClientRect();
  return (
    null !== view &&
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < view.innerHeight &&
    box.left < view.innerWidth &&
    'visible' === view.getComputedStyle(frame).visibility &&
    !isTransparent(frame, view)
  );
}

/** A same-origin frame as an image of its own viewport, or undefined when it cannot be drawn. */
function frameUrl(
  frame: HTMLIFrameElement | HTMLFrameElement,
  pass: RenderPass,
): string | undefined {
  if (pass.depth >= FRAME_DEPTH_MAX) {
    return undefined;
  }
  const undrawnBefore = pass.undrawn.length;
  const { remaining, framesRemaining } = pass;
  // What this frame put in the picture is thrown away, so it takes nothing from the budgets.
  const giveUp = (): undefined => {
    pass.undrawn.length = undrawnBefore;
    pass.remaining = remaining;
    pass.framesRemaining = framesRemaining;
    return undefined;
  };
  pass.depth += 1;
  try {
    const doc = frame.contentDocument;
    const view = doc?.defaultView;
    if (null === doc || null === view || view === undefined) {
      return undefined;
    }
    const svg = svgOf(
      cloneForRender(doc, pass),
      Math.max(1, view.innerWidth),
      Math.max(1, view.innerHeight),
      paintedBackground(doc),
    );
    // An image inside the picture fails without a word, so read the text before it is trusted.
    if (
      null !== new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('parsererror')
    ) {
      return giveUp();
    }
    const url = svgUrl(svg);
    // The text of this frame holds the frames inside it, so it counts from where they started.
    if (url.length > framesRemaining) {
      return giveUp();
    }
    pass.framesRemaining = framesRemaining - url.length;
    return url;
  } catch {
    // Cross-origin, or a document that cannot be copied. The caller names the frame.
    return giveUp();
  } finally {
    pass.depth -= 1;
  }
}

/** The box that stands for a frame the page cannot read, so it never looks like an empty frame. */
function undrawnUrl(doc: Document, name: string, width: number, height: number): string {
  const note = doc.createElement('div');
  note.textContent = `${UndrawnText.NOTE}: ${name}`;
  note.setAttribute(
    'style',
    `box-sizing:border-box;height:100%;padding:4px;border:1px dashed ${UNDRAWN_FRAME_TOKENS.border};color:${UNDRAWN_FRAME_TOKENS.text};font:12px sans-serif;overflow:hidden`,
  );
  return svgUrl(svgOf(note, Math.max(1, width), Math.max(1, height), UNDRAWN_FRAME_TOKENS.surface));
}

/**
 * Put an image where a frame was. A frame inside an SVG image loads nothing and has no box, so it
 * was missing from the picture and everything below it moved up (#1947).
 */
function drawFrame(
  frame: HTMLIFrameElement | HTMLFrameElement,
  twin: Element,
  pass: RenderPass,
): void {
  const doc = frame.ownerDocument;
  const view = doc.defaultView;
  if (null === view || null !== frame.closest(RETICLE_OVERLAY)) {
    return;
  }
  const image = doc.createElement('img');
  inlineComputed(view, frame, image);
  if (isHtmlElement(twin)) {
    // The scroll offset that the frame's scrolled parent gave its twin.
    for (const name of Array.from(twin.style)) {
      if ('important' === twin.style.getPropertyPriority(name)) {
        image.style.setProperty(name, twin.style.getPropertyValue(name), 'important');
      }
    }
  }
  if (showsInViewport(frame)) {
    const url = frameUrl(frame, pass);
    if (url === undefined) {
      const name = frameName(frame);
      pass.undrawn.push(name);
      image.src = undrawnUrl(doc, name, frame.clientWidth, frame.clientHeight);
    } else {
      image.src = url;
    }
  } else {
    // Out of the picture: keep the box, so the rest of the page stays where it is.
    image.style.setProperty('visibility', 'hidden', 'important');
  }
  twin.replaceWith(image);
}

/**
 * The document, ready to draw: live form state and the current animation frame carried over, secrets masked, scripts and Reticle's
 * own UI removed, every readable stylesheet inlined into one `<style>` (a linked sheet would not
 * load inside an SVG image), the top layer drawn on top, and the viewport in the frame.
 */
export function cloneForRender(doc: Document, pass: RenderPass = newPass()): HTMLElement {
  const root = doc.documentElement;
  const clone = root.cloneNode(true) as HTMLElement;
  // Same tree, same order: walk both together before anything is removed from the clone.
  const live = root.querySelectorAll('*');
  const copied = clone.querySelectorAll('*');
  const moving = animationsByElement(doc);
  const pairs: Array<readonly [Element, Element]> = [];
  live.forEach((el, i) => {
    const twin = copied[i];
    if (twin !== undefined) {
      pairs.push([el, twin]);
      const animations = moving.get(el);
      if (animations !== undefined) {
        freezeMotion(el, twin, animations);
      }
    }
  });
  (clone.querySelector('body') ?? clone).append(...liftTopLayer(doc, pairs));
  // Apply offsets and image visibility after the top layer has copied its computed styles.
  const twins = new Map(pairs);
  for (const [el, twin] of pairs) {
    carryState(el, twin, twins);
    if (isImage(el) && isImage(twin)) {
      pass.remaining -= inlineImage(el, twin, pass.remaining);
    } else if (isFrame(el)) {
      drawFrame(el, twin, pass);
    }
  }
  const dropped = [
    RETICLE_OVERLAY,
    'picture > source',
    'script',
    'noscript',
    'link[rel~="stylesheet"]',
    'style',
  ];
  clone.querySelectorAll(dropped.join(',')).forEach((el) => el.remove());
  const style = doc.createElement('style');
  style.textContent = readableCss(doc);
  (clone.querySelector('head') ?? clone).append(style);
  showViewport(doc, clone);
  return clone;
}

/** The colour the document paints behind itself, or undefined when what is under it shows through. */
function paintedBackground(doc: Document): string | undefined {
  const view = doc.defaultView;
  for (const el of [doc.body, doc.documentElement]) {
    if (null === view || null === el) {
      continue;
    }
    const colour = view.getComputedStyle(el).backgroundColor;
    if (colour.length > 0 && 'transparent' !== colour && 'rgba(0, 0, 0, 0)' !== colour) {
      return colour;
    }
  }
  return undefined;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(
      () => reject(new Error('the page did not render in time')),
      LOAD_TIMEOUT_MS,
    );
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('the page could not be drawn as an image'));
    };
    img.src = url;
  });
}

/** Split base64 into strings the transport carries whole. */
function chunked(base64: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < base64.length; i += CHUNK_CHARS) {
    out.push(base64.slice(i, i + CHUNK_CHARS));
  }
  return out;
}

/** Draw the visible viewport to a JPEG, longest side at most STEP_SCREENSHOT.MAX_SIDE_PX. */
export async function renderPage(): Promise<RenderResult> {
  try {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const pass = newPass();
    const img = await loadImage(svgUrl(svgOf(cloneForRender(document, pass), width, height)));
    // Without a colour, a transparent body comes out black in a JPEG.
    const background = paintedBackground(document) ?? FALLBACK_BACKGROUND;
    const more = pass.undrawn.length - UNDRAWN_MAX;
    const undrawnFrames = [
      ...pass.undrawn.slice(0, UNDRAWN_MAX),
      ...(more > 0 ? [`${String(more)} ${UndrawnText.MORE}`] : []),
    ];
    let scale = Math.min(1, STEP_SCREENSHOT.MAX_SIDE_PX / Math.max(width, height));
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1, scale *= SHRINK) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      if (null === ctx) {
        return { ok: false, reason: 'this page has no 2D canvas to draw into' };
      }
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      // Throws SecurityError where the engine taints a canvas drawn from a foreignObject (WebKit).
      const base64 = canvas
        .toDataURL(JPEG_MIME, STEP_SCREENSHOT.JPEG_QUALITY)
        .replace(DATA_URL_PREFIX, '');
      if (base64.length <= BUDGET_CHARS) {
        return {
          ok: true,
          width: canvas.width,
          height: canvas.height,
          chunks: chunked(base64),
          ...(0 === undrawnFrames.length ? {} : { undrawnFrames }),
        };
      }
    }
    return { ok: false, reason: 'the rendered page was too large to send, even scaled down' };
  } catch (error) {
    return { ok: false, reason: errorText(error) };
  }
}
