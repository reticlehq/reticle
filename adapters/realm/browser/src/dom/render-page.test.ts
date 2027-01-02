import { afterEach, describe, expect, it, vi } from 'vitest';
import { RETICLE_OVERLAY_SELECTOR } from '@reticlehq/core';
import { cloneForRender, MASK, newPass } from './render-page.js';

/**
 * The rendered step screenshot leaves the machine with its run, so what the page DRAWS is what the
 * platform stores. A typed password, or a token sitting in a text box, must never reach the image.
 */
describe('cloneForRender', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    Reflect.deleteProperty(document, 'getAnimations');
    Reflect.deleteProperty(window, 'scrollX');
    Reflect.deleteProperty(window, 'scrollY');
    vi.restoreAllMocks();
  });

  it('masks a password and a secret-named field, and keeps what the user typed elsewhere', () => {
    document.body.innerHTML =
      '<input id="pw" type="password"><input id="tok" name="token"><input id="email">' +
      '<textarea id="note"></textarea><input id="ok" type="checkbox">';
    (document.getElementById('pw') as HTMLInputElement).value = 'hunter2';
    (document.getElementById('tok') as HTMLInputElement).value = 'sk-live-123';
    (document.getElementById('email') as HTMLInputElement).value = 'a@b.co';
    (document.getElementById('note') as HTMLTextAreaElement).value = 'hello';
    (document.getElementById('ok') as HTMLInputElement).checked = true;

    const html = new XMLSerializer().serializeToString(cloneForRender(document));

    expect(html).not.toContain('hunter2');
    expect(html).not.toContain('sk-live-123');
    expect(html).toContain(MASK);
    expect(html).toContain('a@b.co');
    expect(html).toContain('hello');
    expect(html).toMatch(/id="ok"[^>]*checked/);
  });

  it("leaves out Reticle's own UI and every script", () => {
    document.body.innerHTML =
      '<p>app</p><script>var x = 1;</script><div data-reticle-hud>RETICLE-HUD</div>';
    expect(document.querySelector(RETICLE_OVERLAY_SELECTOR)).not.toBeNull();

    const html = new XMLSerializer().serializeToString(cloneForRender(document));

    expect(html).toContain('app');
    expect(html).not.toContain('RETICLE-HUD');
    expect(html).not.toContain('var x');
  });

  it('draws an animated row at the frame the page shows now, not at the first keyframe', () => {
    // An SVG image starts every animation again at its first frame. A row that fades in from
    // opacity 0 was drawn blank, so the screenshot left out content that the user could see.
    document.body.innerHTML = '<ul><li id="row" style="animation: fade 1s">row text</li></ul>';
    const row = document.getElementById('row') as HTMLElement;
    const effect = {
      target: row,
      getKeyframes: () => [
        { opacity: '0', offset: 0 },
        { opacity: '1', offset: 1 },
      ],
    };
    Object.assign(document, { getAnimations: () => [{ effect }] });
    row.style.opacity = '0.9';

    const twin = cloneForRender(document).querySelector('#row') as HTMLElement;

    expect(twin.style.animation).toBe('none');
    expect(twin.style.opacity).toBe('0.9');
  });

  it('moves the frame to the viewport without a transform, so a fixed overlay fills the viewport', () => {
    // #2433: a transform on the root makes the root the box that a fixed element fills. A
    // full-screen overlay was drawn only as tall as the content: a thin band across the top.
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 550, configurable: true });
    document.body.innerHTML = '<p>page</p>';

    const clone = cloneForRender(document);

    expect(clone.style.transform).toBe('');
    expect(clone.style.position).toBe('relative');
    expect(clone.style.top).toBe('-550px');
    expect(clone.style.left).toBe('0px');
  });

  it('draws a modal dialog above everything, with its backdrop, and not where it sits in the tree', () => {
    // #2433: the clone keeps `open` but not the top layer. The dialog was drawn inside its parent,
    // under an overlay that stacked above that parent, so the screenshot left it out.
    document.body.innerHTML =
      '<div id="wrap" style="position:relative;z-index:1"><p>page</p>' +
      '<dialog id="d" open><h2 id="title" style="color:rgb(1, 2, 3)">Dialog title</h2>' +
      '<script>var y = 1;</script></dialog></div>' +
      '<div style="position:fixed;inset:0;z-index:50"></div>';
    const dialog = document.getElementById('d') as HTMLDialogElement;
    // jsdom has no showModal() and no top layer; a real browser matches `:modal` here.
    vi.spyOn(dialog, 'matches').mockImplementation((selector) => ':modal' === selector);

    const clone = cloneForRender(document);

    const twin = clone.querySelector('#d') as HTMLElement;
    expect(clone.querySelector('#wrap #d')).toBeNull();
    const host = twin.parentElement as HTMLElement;
    expect(host.parentElement).toBe(clone.querySelector('body'));
    expect(host).toBe(clone.querySelector('body')?.lastElementChild);
    expect(host.style.position).toBe('fixed');
    expect(host.style.zIndex).toBe('2147483647');
    expect(twin.style.position).toBe('fixed');
    expect(twin.style.zIndex).toBe('2147483647');
    // Styled as the page shows it now, since the selectors that styled it in place do not reach it.
    expect((twin.querySelector('#title') as HTMLElement).style.color).toBe('rgb(1, 2, 3)');
    expect(new XMLSerializer().serializeToString(clone)).not.toContain('var y');
  });

  it('leaves a dialog that is not in the top layer where it is', () => {
    document.body.innerHTML = '<div id="wrap"><dialog id="d" open>inline</dialog></div>';

    const clone = cloneForRender(document);

    expect(clone.querySelector('#wrap #d')).not.toBeNull();
    expect((clone.querySelector('#d') as HTMLElement).style.position).toBe('');
  });

  it('draws only loaded local images and clears responsive sources and broken placeholders', () => {
    document.body.innerHTML =
      '<picture><source srcset="/large"><img src="/logo" srcset="/small"></picture>' +
      '<img src="/remote" alt="missing"><img src="/loading"><img src="/tainted">';
    const [logo, remote, loading, tainted] = Array.from(document.images);
    for (const img of document.images) {
      Object.defineProperties(img, {
        complete: { value: img !== loading },
        naturalWidth: { value: 30 },
        naturalHeight: { value: 20 },
        currentSrc: { value: img === remote ? 'https://other.example/logo' : img.src },
      });
    }
    const drawImage = vi.fn<(img: CanvasImageSource, ...args: number[]) => void>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValueOnce('data:image/png;base64,AAAA')
      .mockImplementation(() => {
        throw new DOMException('tainted', 'SecurityError');
      });
    const clone = cloneForRender(document);
    expect(clone.querySelector('img')?.src).toBe('data:image/png;base64,AAAA');
    expect(clone.querySelector('[srcset]')).toBeNull();
    expect(clone.querySelectorAll('img[src]')).toHaveLength(1);
    expect(clone.querySelector('img[alt="missing"]')?.getAttribute('style')).toContain('hidden');
    expect(drawImage.mock.calls.map(([img]) => img)).toEqual([logo, tainted]);
    expect(logo?.getAttribute('src')).toBe('/logo');
  });

  it('shares the inline image budget across the page', () => {
    const url = 'data:image/png;base64,' + 'A'.repeat(120_000);
    document.body.innerHTML = `<img src="${url}"><img src="${url}">`;
    for (const img of document.images) {
      Object.defineProperties(img, {
        complete: { value: true },
        naturalWidth: { value: 1 },
        naturalHeight: { value: 1 },
      });
    }
    expect(cloneForRender(document).querySelectorAll('img[src]')).toHaveLength(1);
  });

  it('moves nested panel content on both axes and keeps the original transform', () => {
    document.body.innerHTML =
      '<div id="panel"><div id="inner" style="transform: scale(2)"><p>row</p></div></div>';
    const panel = document.getElementById('panel') as HTMLElement;
    panel.scrollTop = 42;
    panel.scrollLeft = 7;
    const inner = document.getElementById('inner') as HTMLElement;
    inner.scrollTop = 5;
    const clone = cloneForRender(document);
    const copy = clone.querySelector('#inner') as HTMLElement;
    expect(copy.style.translate).toBe('-7px -42px');
    expect(copy.style.transform).toBe('scale(2)');
    expect(copy.querySelector('p')?.style.translate).toBe('0px -5px');
    expect(inner.style.translate).toBe('');
  });

  it('adds the scroll offset to a child translate and lets an inline child move', () => {
    document.body.innerHTML =
      '<div id="panel"><div id="lifted" style="translate: 0px 100px">a</div><a id="link" href="#">b</a></div>';
    const panel = document.getElementById('panel') as HTMLElement;
    panel.scrollTop = 40;
    const clone = cloneForRender(document);
    expect((clone.querySelector('#lifted') as HTMLElement).style.translate).toBe('0px 60px');
    const link = clone.querySelector('#link') as HTMLElement;
    expect(link.style.translate).toBe('0px -40px');
    expect(link.style.display).toBe('inline-block');
  });

  it('keeps the laid-out box of an image that was shrunk to fit', () => {
    document.body.innerHTML = '<img src="/wide">';
    const img = document.images[0] as HTMLImageElement;
    Object.defineProperties(img, {
      complete: { value: true },
      naturalWidth: { value: 3200 },
      naturalHeight: { value: 800 },
      width: { value: 1200 },
      height: { value: 300 },
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,AAAA',
    );
    const copy = cloneForRender(document).querySelector('img') as HTMLImageElement;
    expect(copy.src).toBe('data:image/png;base64,AAAA');
    expect([copy.width, copy.height]).toEqual([1200, 300]);
  });
});

/** A frame inside an SVG image loads nothing, so each one is drawn or named here (#1947). */
describe('cloneForRender: frames', () => {
  const box = { left: 0, top: 0, right: 300, bottom: 160, width: 300, height: 160 } as DOMRect;

  function addFrame(
    html: string | null,
    attributes: Record<string, string> = {},
    rect = box,
  ): { body: HTMLElement } {
    const frame = document.createElement('iframe');
    for (const [name, value] of Object.entries(attributes)) {
      frame.setAttribute(name, value);
    }
    document.body.append(frame);
    frame.getBoundingClientRect = () => rect;
    const body = frame.contentDocument?.body ?? document.createElement('body');
    if (null === html) {
      Object.defineProperty(frame, 'contentDocument', { value: null });
    } else {
      body.innerHTML = html;
    }
    return { body };
  }

  function draw(limits: Partial<ReturnType<typeof newPass>> = {}) {
    const pass = { ...newPass(), ...limits };
    const clone = cloneForRender(document, pass);
    const images = Array.from(clone.querySelectorAll('img')).map((img) =>
      decodeURIComponent(img.src),
    );
    return { clone, images, undrawn: pass.undrawn, pass };
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('draws a same-origin frame from its own document', () => {
    addFrame('<table><tr><td>row 7</td></tr></table>');

    const { clone, images, undrawn } = draw();

    expect(clone.querySelector('iframe')).toBeNull();
    expect(images).toHaveLength(1);
    expect(images[0]).toContain('row 7');
    expect(undrawn).toEqual([]);
  });

  it('masks a secret inside a frame, whose elements belong to another realm', () => {
    const { body } = addFrame(
      '<input id="pw" type="password"><input name="token"><input id="city">',
    );
    const values = ['hunter2', 'sk-live-123', 'Oslo'];
    body.querySelectorAll('input').forEach((input, i) => {
      input.value = values[i] ?? '';
    });

    const drawn = draw().images.join('');

    expect(drawn).not.toContain('hunter2');
    expect(drawn).not.toContain('sk-live-123');
    expect(drawn).toContain(MASK);
    expect(drawn).toContain('Oslo');
  });

  it('labels and names a frame it cannot read, without the path or query of its address', () => {
    addFrame(null, { src: 'https://pay.example/embed/s3cret?token=abc', title: 'Pay <now>' });

    const { images, undrawn } = draw();

    expect(undrawn).toEqual(['Pay <now> (https://pay.example)']);
    expect(images[0]).toContain('Frame not drawn: Pay &lt;now&gt; (https://pay.example)');
    expect(images[0]).not.toMatch(/s3cret|token=abc/);
  });

  it('names an unreadable frame inside a readable one', () => {
    const { body } = addFrame('<iframe title="Inner"></iframe>');
    const inner = body.querySelector('iframe') as HTMLIFrameElement;
    inner.getBoundingClientRect = () => box;
    Object.defineProperty(inner, 'contentDocument', { value: null });

    expect(draw().undrawn).toEqual(['Inner']);
  });

  it('counts a frame once against the budget, with the frames inside it', () => {
    const { body } = addFrame('<iframe title="Inner"></iframe>');
    const inner = body.querySelector('iframe') as HTMLIFrameElement;
    inner.getBoundingClientRect = () => box;

    const { clone, pass } = draw({ framesRemaining: 100_000 });

    const outer = clone.querySelector('img')?.src ?? '';
    expect(outer.length).toBeGreaterThan(0);
    expect(pass.framesRemaining).toBe(100_000 - outer.length);
  });

  it('names a frame that is over the budget, and draws the smaller one after it', () => {
    addFrame(`<p>${'x'.repeat(20_000)}</p>`, { title: 'Big' });
    addFrame('<p>row 7</p>', { title: 'Small' });

    const { images, undrawn } = draw({ framesRemaining: 10_000 });

    expect(undrawn).toEqual(['Big']);
    expect(images[0]).toContain('Frame not drawn: Big');
    expect(images[1]).toContain('row 7');
  });

  it.each([
    ['below the viewport', {}, { ...box, top: 9000, bottom: 9160 }],
    ['with no size', {}, { ...box, right: 0, bottom: 0, width: 0, height: 0 }],
    ['made transparent', { style: 'opacity: 0' }, box],
    ['made invisible', { style: 'visibility: hidden' }, box],
  ])('keeps the box of a frame %s, and does not name it', (_name, attributes, rect) => {
    addFrame(null, attributes, rect);

    const { clone, images, undrawn } = draw();

    expect(undrawn).toEqual([]);
    expect(images).toEqual(['']);
    expect(clone.querySelector('img')?.style.visibility).toBe('hidden');
  });
});
