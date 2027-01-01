import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dragElement } from './actions-dom.js';

/**
 * An HTML5 drag starts on the draggable element, as a browser does it (#2401).
 *
 * A ref that names a wrapper whose child is `draggable="true"` used to fire `dragstart` on the
 * wrapper, which the child's listener never saw, so the app never began the drag.
 */
describe('dragElement starts the HTML5 drag from the draggable element', () => {
  const original = (globalThis as { DragEvent?: unknown }).DragEvent;

  beforeAll(() => {
    // jsdom has no DragEvent.
    (globalThis as { DragEvent?: unknown }).DragEvent = class extends MouseEvent {
      dataTransfer = null;
    };
  });

  afterAll(() => {
    (globalThis as { DragEvent?: unknown }).DragEvent = original;
  });

  let starts: string[] = [];
  const record = (e: Event): void => {
    starts.push((e.target as HTMLElement).id);
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    starts = [];
    document.addEventListener('dragstart', record);
  });

  afterEach(() => {
    document.removeEventListener('dragstart', record);
    // jsdom has no elementFromPoint of its own; the stub goes, so the next file starts clean.
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

  /** What is under the pointer where the drag starts. */
  const under = (id: string): void => {
    document.elementFromPoint = () => byId(id);
  };

  it('fires dragstart on a draggable child under the pointer', async () => {
    document.body.innerHTML =
      '<ul><li id="row"><div id="handle" draggable="true">x</div></li></ul><div id="dest">d</div>';
    under('handle');
    let drops = 0;
    byId('dest').addEventListener('drop', (e) => {
      drops += 1;
      e.preventDefault();
    });
    await dragElement(byId('row'), document.getElementById('dest'), undefined);
    expect(starts).toEqual(['handle']);
    expect(drops).toBe(1);
  });

  it('still fires dragstart on the element itself when it is draggable', async () => {
    document.body.innerHTML = '<div id="src" draggable="true">s</div><div id="dest">d</div>';
    await dragElement(byId('src'), document.getElementById('dest'), undefined);
    expect(starts).toEqual(['src']);
  });

  it('picks the draggable child under the pointer among several', async () => {
    document.body.innerHTML =
      '<ul id="row"><li draggable="true" id="a">a</li><li draggable="true" id="b"><span id="label">b</span></li></ul><div id="dest">d</div>';
    under('label');
    await dragElement(byId('row'), document.getElementById('dest'), undefined);
    expect(starts).toEqual(['b']);
  });

  it('starts on the draggable parent when the named element is a child of it', async () => {
    document.body.innerHTML =
      '<div id="card" draggable="true"><span id="title">t</span></div><div id="dest">d</div>';
    under('title');
    await dragElement(byId('title'), document.getElementById('dest'), undefined);
    expect(starts).toEqual(['card']);
  });

  it('leaves the source alone when the pointer is not over a draggable child', async () => {
    document.body.innerHTML =
      '<div id="row"><span id="label">l</span><div draggable="true" id="handle">h</div></div><div id="dest">d</div>';
    under('label');
    await dragElement(byId('row'), document.getElementById('dest'), undefined);
    expect(starts).toEqual(['row']);
  });
});
