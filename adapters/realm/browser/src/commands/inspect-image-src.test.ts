// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { refs } from '@/dom/addressing/refs.js';
import { ATTR_VALUE_MAX } from '@/dom/project-attrs.js';
import { ReticleCommand } from '@reticlehq/core';

/** `inspect` reports which image an `<img>` points at, and says so when it cut the value (#2295). */
describe('inspect image src', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  const inspect = (html: string): Record<string, unknown> => {
    document.body.innerHTML = html;
    const el = document.body.firstElementChild;
    const handler = createCommandRegistry().get(ReticleCommand.INSPECT);
    if (handler === undefined || null === el) {
      throw new Error('no inspect command or no element');
    }
    return (handler({ ref: refs.refFor(el) }) ?? {}) as Record<string, unknown>;
  };

  it('includes the src of an image', () => {
    const out = inspect('<img alt="Logo" src="/logo.png" />');
    expect(out['attrs']).toEqual({ src: '/logo.png' });
    expect(out).not.toHaveProperty('attrsTruncated');
  });

  it('reports the full length of a data: URL it cut', () => {
    const src = `data:image/png;base64,${'A'.repeat(5000)}`;
    const out = inspect(`<img alt="captcha" src="${src}" />`);
    expect(out['attrs']).toEqual({ src: src.slice(0, ATTR_VALUE_MAX) });
    expect(out['attrsTruncated']).toEqual({ src: src.length });
  });

  it('omits both fields for an image with no src and for an element that is not an image', () => {
    for (const html of ['<img alt="empty" />', '<iframe src="/frame.html"></iframe>']) {
      const out = inspect(html);
      expect(out).not.toHaveProperty('attrs');
      expect(out).not.toHaveProperty('attrsTruncated');
    }
  });
});
