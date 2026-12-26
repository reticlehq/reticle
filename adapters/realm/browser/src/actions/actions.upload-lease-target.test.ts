import { describe, expect, it } from 'vitest';
import { UPLOAD_LEASE_TARGET_ARG, UPLOAD_LEASE_TARGET_ATTR } from '@reticlehq/core/page';
import { executeAction } from './actions.js';
import { refs } from '@/dom/addressing/refs.js';

describe('upload marks the resolved file input for a leased tab (#1556)', () => {
  it('stamps the resolved file input without firing synthetic input or change events', async () => {
    document.body.innerHTML = '<input id="f" type="file" />';
    const input = document.querySelector('#f') as HTMLInputElement;
    let events = 0;
    input.addEventListener('input', () => {
      events += 1;
    });
    input.addEventListener('change', () => {
      events += 1;
    });

    await executeAction(refs.refFor(input), 'upload', {
      [UPLOAD_LEASE_TARGET_ARG]: 'lease-u1',
    });

    expect(input.getAttribute(UPLOAD_LEASE_TARGET_ATTR)).toBe('lease-u1');
    expect(events).toBe(0);
    expect(input.files?.length ?? 0).toBe(0);
  });

  it('marks the hidden file input behind a dropzone button', async () => {
    document.body.innerHTML =
      '<div class="dropzone"><button id="b" data-testid="pick">Browse</button><input id="f" type="file" hidden /></div>';
    const button = document.querySelector('#b') as HTMLButtonElement;
    const input = document.querySelector('#f') as HTMLInputElement;

    const result = await executeAction(refs.refFor(button), 'upload', {
      [UPLOAD_LEASE_TARGET_ARG]: 'lease-u2',
    });

    expect(input.getAttribute(UPLOAD_LEASE_TARGET_ATTR)).toBe('lease-u2');
    expect(result.testid).toBe('pick');
  });

  it('marks a file input inside an open shadow root', async () => {
    document.body.innerHTML = '<div id="host"></div>';
    const host = document.querySelector('#host') as HTMLDivElement;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div><button id="b">Choose</button><input id="f" type="file" /></div>';
    const button = shadow.querySelector('#b') as HTMLButtonElement;
    const input = shadow.querySelector('#f') as HTMLInputElement;

    await executeAction(refs.refFor(button), 'upload', {
      [UPLOAD_LEASE_TARGET_ARG]: 'lease-u3',
    });

    expect(input.getAttribute(UPLOAD_LEASE_TARGET_ATTR)).toBe('lease-u3');
  });

  it('refuses an empty lease target marker instead of fabricating a file', async () => {
    document.body.innerHTML = '<input id="f" type="file" />';
    const input = document.querySelector('#f') as HTMLInputElement;

    await expect(
      executeAction(refs.refFor(input), 'upload', {
        [UPLOAD_LEASE_TARGET_ARG]: '',
      }),
    ).rejects.toThrow(/upload needs/);
  });
});
