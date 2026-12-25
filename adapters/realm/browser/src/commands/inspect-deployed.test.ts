// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.com/"}
import { ReticleCommand } from '@reticlehq/core';
import { expect, it } from 'vitest';
import { refs } from '@/dom/addressing/refs.js';
import { createCommandRegistry } from './commands.js';

it('recognizes stamps elsewhere on a deployed page when the inspected element lacks one', () => {
  document.body.innerHTML =
    '<header data-reticle-source="src/Header.tsx:12:4">Header</header><button>Save</button>';
  const button = document.querySelector('button');
  const inspect = createCommandRegistry().get(ReticleCommand.INSPECT);
  if (null === button || undefined === inspect) {
    throw new Error('Missing inspect fixture');
  }
  const result = inspect({ ref: refs.refFor(button) }) as { sourceUnavailable?: string };
  expect(result.sourceUnavailable).toContain('Others on the page do');
});
