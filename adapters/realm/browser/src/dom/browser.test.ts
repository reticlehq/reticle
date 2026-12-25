import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ElementState, REDACTED_VALUE, SnapshotMode } from '@reticlehq/core';
import { getAccessibleName, getRole, getStates } from './a11y.js';
import { buildSnapshot } from './snapshot.js';
import { matchQuery, runQuery } from './query.js';
import { ATTR_VALUE_MAX } from './project-attrs.js';
import { registerCapabilities } from '@/registry/capabilities.js';
import { executeAction } from '@/actions/actions.js';
import { refs } from './addressing/refs.js';

function render(html: string): void {
  document.body.innerHTML = html;
}

describe('a11y', () => {
  it('computes implicit roles', () => {
    render('<button>Go</button><a href="/x">Home</a><input type="checkbox" />');
    const [button, link, checkbox] = [
      document.querySelector('button'),
      document.querySelector('a'),
      document.querySelector('input'),
    ];
    expect(getRole(button as Element)).toBe('button');
    expect(getRole(link as Element)).toBe('link');
    expect(getRole(checkbox as Element)).toBe('checkbox');
  });

  it('derives accessible name from content, label, and aria-label', () => {
    render(`
      <button>Pay $42</button>
      <label>Email <input id="e" /></label>
      <button aria-label="Close dialog">×</button>
    `);
    expect(getAccessibleName(document.querySelector('button') as Element)).toBe('Pay $42');
    expect(getAccessibleName(document.getElementById('e') as Element)).toBe('Email');
    expect(getAccessibleName(document.querySelectorAll('button')[1] as Element)).toBe(
      'Close dialog',
    );
  });

  it('reports disabled and checked states', () => {
    render('<button disabled>X</button><input type="checkbox" checked />');
    expect(getStates(document.querySelector('button') as Element)).toContain(ElementState.DISABLED);
    expect(getStates(document.querySelector('input') as Element)).toContain(ElementState.CHECKED);
  });

  it('reads a control inside a disabled fieldset as disabled, except in its first legend', () => {
    render(`
      <fieldset disabled>
        <legend><button id="in-legend">Help</button></legend>
        <button id="save">Save</button>
        <input id="name" />
      </fieldset>
    `);
    expect(getStates(document.getElementById('save') as Element)).toContain(ElementState.DISABLED);
    expect(getStates(document.getElementById('name') as Element)).toContain(ElementState.DISABLED);
    expect(getStates(document.getElementById('in-legend') as Element)).toContain(
      ElementState.ENABLED,
    );
  });

  it('reads a disabled option, and an option in a disabled optgroup, as disabled', () => {
    render(`
      <select>
        <option id="open">Open</option>
        <option id="off" disabled>Off</option>
        <optgroup label="Legacy" disabled><option id="grouped">Grouped</option></optgroup>
      </select>
    `);
    expect(getStates(document.getElementById('open') as Element)).toContain(ElementState.ENABLED);
    expect(getStates(document.getElementById('off') as Element)).toContain(ElementState.DISABLED);
    expect(getStates(document.getElementById('grouped') as Element)).toContain(
      ElementState.DISABLED,
    );
  });

  it('still reads aria-disabled as disabled', () => {
    render('<div role="button" aria-disabled="true">Go</div>');
    expect(getStates(document.querySelector('[role="button"]') as Element)).toContain(
      ElementState.DISABLED,
    );
  });

  it('reads the first summary of an open details as expanded, and of a closed one as not', () => {
    render(`
      <details id="faq" open><summary>FAQ</summary><summary id="second">More</summary>Answer</details>
      <details><summary id="closed">Shipping</summary>Answer</details>
    `);
    expect(getStates(document.querySelector('#faq > summary') as Element)).toContain(
      ElementState.EXPANDED,
    );
    expect(getStates(document.getElementById('second') as Element)).not.toContain(
      ElementState.EXPANDED,
    );
    expect(getStates(document.getElementById('closed') as Element)).not.toContain(
      ElementState.EXPANDED,
    );
  });

  it('still reads aria-expanded as expanded', () => {
    render('<button aria-expanded="true">Menu</button>');
    expect(getStates(document.querySelector('button') as Element)).toContain(ElementState.EXPANDED);
  });

  it('reports pressed state from aria-pressed', () => {
    render('<button aria-pressed="true">Bold</button><button aria-pressed="false">Italic</button>');
    const bold = document.querySelector('[aria-pressed="true"]') as Element;
    const italic = document.querySelector('[aria-pressed="false"]') as Element;
    expect(getStates(bold)).toContain(ElementState.PRESSED);
    expect(getStates(italic)).not.toContain(ElementState.PRESSED);
  });

  it('reports selected state from aria-selected', () => {
    render(
      '<div role="tablist"><button role="tab" aria-selected="true">Overview</button><button role="tab" aria-selected="false">Settings</button></div>',
    );
    const active = document.querySelector('[aria-selected="true"]') as Element;
    const inactive = document.querySelector('[aria-selected="false"]') as Element;
    expect(getStates(active)).toContain(ElementState.SELECTED);
    expect(getStates(inactive)).not.toContain(ElementState.SELECTED);
  });

  it('reports selected state for a selected native option', () => {
    render('<select><option id="a">Alpha</option><option id="b" selected>Beta</option></select>');
    expect(getStates(document.getElementById('a') as Element)).not.toContain(ElementState.SELECTED);
    expect(getStates(document.getElementById('b') as Element)).toContain(ElementState.SELECTED);
  });

  it('reports current state from aria-current when set to a value other than false', () => {
    render(`
      <nav>
        <a id="page" href="/home" aria-current="page">Home</a>
        <a id="step" href="/step" aria-current="step">Step 2</a>
        <a id="off" href="/about" aria-current="false">About</a>
        <a id="empty" href="/empty" aria-current="">Empty</a>
        <a id="none" href="/other">Other</a>
      </nav>
    `);
    expect(getStates(document.getElementById('page') as Element)).toContain(ElementState.CURRENT);
    expect(getStates(document.getElementById('step') as Element)).toContain(ElementState.CURRENT);
    expect(getStates(document.getElementById('off') as Element)).not.toContain(
      ElementState.CURRENT,
    );
    expect(getStates(document.getElementById('empty') as Element)).not.toContain(
      ElementState.CURRENT,
    );
    expect(getStates(document.getElementById('none') as Element)).not.toContain(
      ElementState.CURRENT,
    );
  });
});

describe('snapshot', () => {
  it('renders a semantic tree with refs for interactive elements', () => {
    render(`
      <main>
        <h1>Checkout</h1>
        <form aria-label="Payment">
          <input aria-label="Card number" />
          <button>Pay $42.00</button>
        </form>
      </main>
    `);
    const snap = buildSnapshot({ mode: SnapshotMode.FULL });
    expect(snap.tree).toContain('heading "Checkout"');
    expect(snap.tree).toContain('button "Pay $42.00"');
    expect(snap.tree).toMatch(/textbox "Card number" \(ref=e\d+\)/);
    expect(snap.status.route).toBeDefined();
  });

  it('pierces open shadow DOM so web-component content is visible', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const btn = document.createElement('button');
    btn.textContent = 'Shadow Save';
    shadow.appendChild(btn);
    const snap = buildSnapshot({ mode: SnapshotMode.FULL });
    expect(snap.tree).toContain('Shadow Save');
  });

  it('interactive mode lists only actionable elements', () => {
    render(
      '<div><h1>Title</h1><button>Click</button><input type="search" aria-label="Find item" /></div>',
    );
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).toContain('button "Click"');
    expect(snap.tree).toContain('searchbox "Find item"');
    expect(snap.tree).not.toContain('heading');
  });

  it('a missing scope snapshots NOTHING and flags scopeMissing — never a whole-page fallback', () => {
    render('<main><button>Real</button></main>');
    const snap = buildSnapshot({ mode: SnapshotMode.FULL, scope: '#modal-gone' });
    expect(snap.scopeMissing).toBe(true);
    expect(snap.tree).toBe(''); // did NOT fall back to snapshotting the whole page
    expect(snap.tree).not.toContain('Real');
  });

  it('a resolving scope snapshots that subtree without scopeMissing', () => {
    render('<div id="panel"><button>Inside</button></div><button>Outside</button>');
    const snap = buildSnapshot({ mode: SnapshotMode.FULL, scope: '#panel' });
    expect(snap.scopeMissing).toBeUndefined();
    expect(snap.tree).toContain('Inside');
    expect(snap.tree).not.toContain('Outside');
  });

  it('includes text content of generic containers so silent content removal is visible', () => {
    // KPI-card shape: generic divs with no role/name carry the value text. Without this,
    // removing a card is invisible to the snapshot (the silent-DOM benchmark blind spot).
    render('<div class="kpi"><div>Deploys</div><div>1240</div></div>');
    const snap = buildSnapshot({ mode: SnapshotMode.FULL });
    expect(snap.tree).toContain('Deploys');
    expect(snap.tree).toContain('1240');
  });

  it('a snapshot changes when a generic text node is removed (detects the regression)', () => {
    render('<section><div>Alpha</div><div>Beta</div></section>');
    const before = buildSnapshot({ mode: SnapshotMode.FULL }).tree;
    const section = document.querySelector('section');
    const last = section?.lastElementChild ?? null;
    if (section !== null && last !== null) section.removeChild(last);
    const after = buildSnapshot({ mode: SnapshotMode.FULL }).tree;
    expect(before).not.toBe(after);
    expect(after).not.toContain('Beta');
  });

  it('keeps interactive mode lean: omits generic text content', () => {
    render('<div>JustText</div><button>Go</button>');
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).not.toContain('JustText');
    expect(snap.tree).toContain('button "Go"');
  });

  it('interactive mode keeps live regions: an alert is the app SAYING the action failed', () => {
    // Drove a real login against bench-app: the click returned ok/settled with a DOM mutation, and
    // interactive mode — the mode the tool description recommends for being ~3x smaller — showed
    // the same three controls as before. The error text was only in FULL. An agent that follows
    // the advice it is given is structurally blind to the failure it just caused.
    render(
      '<form><input aria-label="Email"><button>Sign in</button></form><div role="alert">Invalid email or password</div>',
    );
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).toContain('Invalid email or password');
  });

  it('interactive mode keeps an aria-live region even when the role is not alert', () => {
    render('<div aria-live="polite">Saved 3 of 5</div><button>Go</button>');
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).toContain('Saved 3 of 5');
  });

  it('interactive mode still drops ordinary text: the exemption is announcements only', () => {
    render('<div aria-live="off">Muted</div><div>Chatter</div><button>Go</button>');
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).not.toContain('Chatter');
    expect(snap.tree).not.toContain('Muted'); // aria-live="off" is explicitly NOT an announcement
    expect(snap.tree).toContain('button "Go"');
  });

  it('emits a layout signature for grid containers so a CLS/layout regression is visible', () => {
    // A layout regression (column count change) leaves the role+text tree identical — only
    // the computed layout differs. The signature makes that visible (a11y-only tools cannot).
    render('<div style="display:grid;grid-template-columns:1fr 1fr"><span>a</span></div>');
    const snap = buildSnapshot({ mode: SnapshotMode.FULL });
    expect(snap.tree).toContain('grid-cols:');
  });

  it('the layout signature changes when grid columns change (detects the regression)', () => {
    render('<main style="display:grid;grid-template-columns:1fr 1fr"><span>x</span></main>');
    const before = buildSnapshot({ mode: SnapshotMode.FULL }).tree;
    const main = document.querySelector('main');
    if (main instanceof HTMLElement) main.style.gridTemplateColumns = '1fr 1fr 1fr';
    const after = buildSnapshot({ mode: SnapshotMode.FULL }).tree;
    expect(before).not.toBe(after);
  });

  it('omits the layout signature in interactive mode (kept lean)', () => {
    render('<div style="display:grid;grid-template-columns:1fr 1fr"><button>Go</button></div>');
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).not.toContain('grid-cols:');
  });
});

describe('query', () => {
  beforeEach(() => {
    render(`
      <button>Pay</button>
      <button disabled>Submit</button>
      <div role="dialog" aria-label="Order confirmed">Done</div>
    `);
  });

  it('matches by role + name', () => {
    const result = matchQuery({ role: 'button', name: 'Pay' });
    expect(result.matched).toBe(true);
    expect(result.elements[0]?.name).toBe('Pay');
  });

  it('filters by state', () => {
    const enabled = matchQuery({ role: 'button', name: 'Submit' }, ElementState.ENABLED);
    expect(enabled.matched).toBe(false);
    const disabled = matchQuery({ role: 'button', name: 'Submit' }, ElementState.DISABLED);
    expect(disabled.matched).toBe(true);
  });

  it('filters by pressed state (#1144)', () => {
    render('<button aria-pressed="true">Bold</button><button aria-pressed="false">Italic</button>');
    const pressed = matchQuery({ role: 'button', name: 'Bold' }, ElementState.PRESSED);
    expect(pressed.matched).toBe(true);
    expect(pressed.count).toBe(1);
    const notPressed = matchQuery({ role: 'button', name: 'Italic' }, ElementState.PRESSED);
    expect(notPressed.matched).toBe(false);
  });

  it('filters by selected and current states (#2472)', () => {
    render(`
      <div role="tablist">
        <button role="tab" aria-selected="true">Overview</button>
        <button role="tab" aria-selected="false">Settings</button>
      </div>
      <nav>
        <a href="/home" aria-current="page">Home</a>
        <a href="/about" aria-current="false">About</a>
      </nav>
    `);
    expect(matchQuery({ role: 'tab', name: 'Overview' }, ElementState.SELECTED).matched).toBe(true);
    expect(matchQuery({ role: 'tab', name: 'Settings' }, ElementState.SELECTED).matched).toBe(
      false,
    );
    expect(matchQuery({ role: 'link', name: 'Home' }, ElementState.CURRENT).matched).toBe(true);
    expect(matchQuery({ role: 'link', name: 'About' }, ElementState.CURRENT).matched).toBe(false);
  });

  it('matches a dialog by role', () => {
    expect(matchQuery({ role: 'dialog' }).matched).toBe(true);
  });

  it('honors name in the by+value form (regression)', () => {
    // by:'role'+value:'button'+name must not return every button.
    const result = matchQuery({ by: 'role', value: 'button', name: 'Pay' });
    expect(result.count).toBe(1);
    expect(result.elements[0]?.name).toBe('Pay');
  });

  it('matches testid exactly, not as a substring (regression)', () => {
    document.body.innerHTML =
      '<div data-testid="toast">t</div><button data-testid="show-toast">b</button>';
    // "toast" must NOT also match "show-toast".
    expect(matchQuery({ by: 'testid', value: 'toast' }).count).toBe(1);
    expect(matchQuery({ testid: 'toast' }).elements[0]?.role).toBe('generic');
  });
});

describe('query empty hint', () => {
  beforeEach(() => {
    render('');
  });

  it('returns presentTestids containing other testids on a zero-match query', () => {
    render('<div data-testid="cart-list"></div><div data-testid="cart-total"></div>');
    const r = runQuery({ role: 'button', name: 'Checkout' });
    expect(r.elements).toHaveLength(0);
    expect(r.hint?.presentTestids).toEqual(expect.arrayContaining(['cart-list', 'cart-total']));
  });

  it('omits the hint on a successful match (shape unchanged)', () => {
    render('<button>Pay</button>');
    const r = runQuery({ role: 'button', name: 'Pay' });
    expect(r.elements.length).toBeGreaterThan(0);
    expect(r.hint).toBeUndefined();
  });

  it('flags knownEmptyState when a registered testid is present', () => {
    registerCapabilities({ testids: ['cart-empty-region'] });
    render('<div data-testid="cart-empty-region">No items</div>');
    const r = runQuery({ by: 'testid', value: 'no-such-id' });
    expect(r.hint?.knownEmptyState).toBe(true);
  });

  it('reports knownEmptyState false when present testids are not registered', () => {
    render('<div data-testid="unregistered-thing"></div>');
    const r = runQuery({ by: 'testid', value: 'no-such-id' });
    expect(r.hint?.knownEmptyState).toBe(false);
  });

  it('caps presentTestids at 12 and de-dupes', () => {
    render(
      Array.from({ length: 20 }, (_, i) => `<div data-testid="t${i}"></div>`).join('') +
        '<div data-testid="t0"></div>',
    );
    const r = runQuery({ role: 'button', name: 'nope' });
    expect(r.hint?.presentTestids).toHaveLength(12);
  });

  it('says how many testids the cap cut, so a list that stops is not read as the whole page', () => {
    // The cut is in document order, and a detail panel sits after the header, nav and list. On a
    // page with a dozen testids before it, the panel's are exactly the ones dropped — and a list
    // handed back with no marker reads as "here is what is present", with the panel absent from it.
    // That is what a field reporter read as proof the panel never rendered. A trim is never silent.
    render(
      Array.from({ length: 20 }, (_, i) => `<div data-testid="t${i}"></div>`).join('') +
        '<div data-testid="t0"></div>', // the duplicate must not count twice
    );
    const r = runQuery({ role: 'button', name: 'nope' });
    expect(r.hint?.presentTestids).toHaveLength(12);
    expect(r.hint?.presentTestidsTotal).toBe(20);
  });

  it('omits the total when nothing was cut — present only when it carries information', () => {
    render('<div data-testid="a"></div><div data-testid="b"></div>');
    const r = runQuery({ role: 'button', name: 'nope' });
    expect(r.hint?.presentTestids).toHaveLength(2);
    expect(r.hint?.presentTestidsTotal).toBeUndefined();
  });

  /**
   * A label rendered with `v-html` spans several child nodes, so `by: text` — which reads an
   * element's OWN text nodes — matches nothing while the string is plainly on screen. That verdict is
   * identical to "never rendered", which invites a bug report against a working app.
   */
  it('names the container when the wanted text is split across children', () => {
    render(
      '<div id="row"><span>Move to </span><span>Reticle </span><span>Repro Folder</span></div>',
    );
    const r = runQuery({ text: 'Move to Reticle Repro Folder' });
    expect(r.elements).toHaveLength(0);
    expect(r.hint?.splitText).toBeDefined();
    expect(r.hint?.splitText?.ref).toBeDefined();
  });

  it('picks the DEEPEST container, not the first one that contains the string', () => {
    // Every ancestor up to <body> contains the string; naming <body> is not a locator.
    render('<main><section><p id="tight"><b>Half</b><i> and half</i></p></section></main>');
    const r = runQuery({ text: 'Half and half' });
    const ref = r.hint?.splitText?.ref;
    expect(ref).toBeDefined();
    const resolved = runQuery({ scope: ref, self: true });
    expect(resolved.elements[0]?.text).toContain('Half and half');
  });

  it('omits splitText on an ordinary text miss', () => {
    // The string is genuinely absent — the clause must not fire, or it stops meaning anything.
    render('<div><span>something else entirely</span></div>');
    const r = runQuery({ text: 'not on this page at all' });
    expect(r.hint?.splitText).toBeUndefined();
  });

  it('omits splitText when the miss was not a text search', () => {
    render('<div><span>Save</span><span> changes</span></div>');
    const r = runQuery({ role: 'button', name: 'Save changes' });
    expect(r.hint?.splitText).toBeUndefined();
  });

  it('reflects location in route', () => {
    history.pushState({}, '', '/cart?x=1');
    const r = runQuery({ role: 'button', name: 'nope' });
    expect(r.hint?.route).toBe('/cart?x=1');
  });

  it('names a present region by its aria-labelledby TEXT, not the raw element id', () => {
    render(`
      <h2 id="cart-heading">Your Cart</h2>
      <ul role="list" aria-labelledby="cart-heading"><li role="listitem">item</li></ul>
    `);
    const r = runQuery({ role: 'button', name: 'nope' });
    const listRegion = r.hint?.presentRegions.find((reg) => 'list' === reg.role);
    expect(listRegion?.name).toBe('Your Cart'); // resolved text, not "cart-heading"
  });

  it('does not list the Reticle HUD as a dialog in zero-match hints (#783)', () => {
    render(`
      <main><button>Save</button></main>
      <div data-reticle-overlay>
        <div data-reticle-hud>
          <div role="region" aria-label="Reticle session">panel</div>
        </div>
      </div>
    `);
    const r = runQuery({ testid: 'missing-control' });
    const dialogs = r.hint?.presentRegions.filter((reg) => 'dialog' === reg.role) ?? [];
    expect(dialogs.some((d) => (d.name ?? '').includes('Reticle'))).toBe(false);
  });

  it('skips Reticle overlay nodes in presentRegions even if they still carry role=dialog', () => {
    render(`
      <main><button>Save</button></main>
      <div data-reticle-overlay>
        <div role="dialog" aria-label="Reticle session">panel</div>
      </div>
    `);
    const r = runQuery({ testid: 'missing-control' });
    const dialogs = r.hint?.presentRegions.filter((reg) => 'dialog' === reg.role) ?? [];
    expect(dialogs.some((d) => (d.name ?? '').includes('Reticle'))).toBe(false);
  });
});

describe('actions', () => {
  it('clicks a button via its ref', () => {
    render('<button>Go</button>');
    const button = document.querySelector('button') as HTMLButtonElement;
    const onClick = vi.fn();
    button.addEventListener('click', onClick);
    const ref = refs.refFor(button);
    void executeAction(ref, 'click');
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('fills an input and dispatches input/change', () => {
    render('<input />');
    const input = document.querySelector('input') as HTMLInputElement;
    const onInput = vi.fn();
    input.addEventListener('input', onInput);
    const ref = refs.refFor(input);
    void executeAction(ref, 'fill', { value: '4242' });
    expect(input.value).toBe('4242');
    expect(onInput).toHaveBeenCalled();
  });

  it('rejects with a clear error for a stale ref', async () => {
    render('<button>A</button>');
    const button = document.querySelector('button') as HTMLButtonElement;
    const ref = refs.refFor(button);
    button.remove();
    await expect(executeAction(ref, 'click')).rejects.toThrow(/no longer resolves/);
  });
});

describe('query: open shadow roots and attribute projection', () => {
  beforeEach(() => {
    render('');
  });

  /** Attach an open shadow root containing `html` to a fresh host in the body. */
  const withShadow = (html: string, mode: ShadowRootMode = 'open'): HTMLElement => {
    const host = document.createElement('div');
    host.setAttribute('data-testid', 'shadow-host');
    document.body.append(host);
    host.attachShadow({ mode }).innerHTML = html;
    return host;
  };

  it('finds a testid inside an OPEN shadow root', () => {
    // A single root query does not pierce shadow DOM, so this returned zero on a healthy page, a miss
    // indistinguishable from a genuinely absent element.
    withShadow('<span data-testid="shadow-status">All systems nominal</span>');
    expect(matchQuery({ by: 'testid', value: 'shadow-status' }).count).toBe(1);
  });

  it('finds a role inside an OPEN shadow root', () => {
    withShadow('<button>Refresh status</button>');
    const r = matchQuery({ by: 'role', value: 'button', name: 'Refresh status' });
    expect(r.count).toBe(1);
  });

  it('does NOT reach into a CLOSED shadow root', () => {
    // element.shadowRoot is null by design; the SDK reports this as a blind spot rather than
    // pretending to see through it.
    withShadow('<span data-testid="sealed">hidden</span>', 'closed');
    expect(matchQuery({ by: 'testid', value: 'sealed' }).count).toBe(0);
  });

  it('does not double-count an element reachable from both the host and the root', () => {
    withShadow('<span data-testid="once">x</span>');
    expect(matchQuery({ by: 'testid', value: 'once' }).count).toBe(1);
  });

  it('projects requested attributes so links and images can be inventoried', () => {
    render('<a href="/pricing" data-testid="nav-pricing">Pricing</a>');
    const r = matchQuery({ by: 'testid', value: 'nav-pricing', attrs: ['href'] });
    expect(r.elements[0]?.attrs).toEqual({ href: '/pricing' });
  });

  it('omits attributes the element does not carry rather than emitting empty strings', () => {
    render('<a href="/x" data-testid="l">L</a>');
    const r = matchQuery({ by: 'testid', value: 'l', attrs: ['href', 'src', 'target'] });
    expect(r.elements[0]?.attrs).toEqual({ href: '/x' });
  });

  it('omits attrs entirely when none were requested (shape unchanged for existing callers)', () => {
    render('<a href="/x" data-testid="l">L</a>');
    expect(matchQuery({ by: 'testid', value: 'l' }).elements[0]?.attrs).toBeUndefined();
  });

  it('REDACTS credential-bearing attributes — projection must not become an exfiltration path', () => {
    render('<div data-testid="w" data-auth-token="sk-live-abc123" data-page="3"></div>');
    const r = matchQuery({ by: 'testid', value: 'w', attrs: ['data-auth-token', 'data-page'] });
    expect(r.elements[0]?.attrs?.['data-auth-token']).toBe(REDACTED_VALUE);
    expect(r.elements[0]?.attrs?.['data-page']).toBe('3');
  });

  it('caps a long attribute value so one huge href cannot blow the response budget', () => {
    render(`<a href="/${'x'.repeat(5000)}" data-testid="big">B</a>`);
    const href = matchQuery({ by: 'testid', value: 'big', attrs: ['href'] }).elements[0]?.attrs?.[
      'href'
    ];
    expect((href ?? '').length).toBeLessThanOrEqual(ATTR_VALUE_MAX + 1);
  });

  it('reports the full length of a value it cut, and of no other value', () => {
    const src = `data:image/png;base64,${'A'.repeat(5000)}`;
    render(`<img alt="captcha" id="captcha" src="${src}" />`);
    const found = matchQuery({ by: 'alt', value: 'captcha', attrs: ['src', 'id'] }).elements[0];
    expect(found?.attrs).toEqual({ src: src.slice(0, ATTR_VALUE_MAX), id: 'captcha' });
    expect(found?.attrsTruncated).toEqual({ src: src.length });
  });

  it('omits attrsTruncated when every value is whole, up to the cap itself', () => {
    render(`<img alt="logo" src="${'x'.repeat(ATTR_VALUE_MAX)}" />`);
    const found = matchQuery({ by: 'alt', value: 'logo', attrs: ['src'] }).elements[0];
    expect(found?.attrs?.['src']).toHaveLength(ATTR_VALUE_MAX);
    expect(found).not.toHaveProperty('attrsTruncated');
  });

  it('does not report the length of a redacted value', () => {
    render(`<div data-testid="w" data-auth-token="${'s'.repeat(5000)}"></div>`);
    const found = matchQuery({ by: 'testid', value: 'w', attrs: ['data-auth-token'] }).elements[0];
    expect(found?.attrs).toEqual({ 'data-auth-token': REDACTED_VALUE });
    expect(found).not.toHaveProperty('attrsTruncated');
  });
});

// `mode:"interactive"` is a ROLE filter, and most production UI carries no roles. Measured on
// MarkText, a production Electron editor: interactive returned an empty tree where full found 47
// nodes, because its block picker is `<div>`s. An empty tree reads as an empty page, and the tool
// description recommends this mode as the default — so the cheap view said there was nothing to
// drive.
//
// `data-testid` was tried as the fix, on the premise that it is "a handle its author put there to be
// driven". Measured against Reticle's own instrumented bench app, that premise is false: the lean tree on
// its dashboard went to 16 nodes and 175 tokens, and EIGHT of them were display elements —
// kpi-deploys, kpi-success, kpi-p95, kpi-services, area-chart, activity-feed, brand. Half the
// "interactive" view was things you cannot act on, and the mode roughly doubled to carry them. A
// testid marks what a TEST cares about, which is a superset of what a driver can use, and it did not
// help MarkText either — its controls carry no testid.
//
// What actually fixed MarkText is `leanSkipped`: the count turns an empty tree into "look again in
// full mode", and it costs one number. A testid does NOT supply a name or a ref in `full` either —
// see the A/B on the last test in this block — so a display element marked only by a testid is
// reached with `reticle_look { action: "find", testid }` rather than read out of the tree.
describe('interactive mode stays the actionable view', () => {
  it('excludes a role-less div that only carries a data-testid', () => {
    document.body.innerHTML = `<div data-testid="kpi-deploys">40</div><div>just text</div>`;
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree).not.toContain('kpi-deploys');
    expect(snap.tree).not.toContain('just text');
  });

  // The count is what turns an empty tree into "look again in full mode", and it is the part of the
  // MarkText fix that survives. It counts MEANINGFUL nodes only — a bare div with no name, role or
  // layout is not meaningful in either mode, so a named one is the shape that exercises this.
  it('counts what it passed over, so an empty tree is not an empty page', () => {
    document.body.innerHTML = `<div aria-label="block picker"><span>x</span></div>`;
    const snap = buildSnapshot({ mode: SnapshotMode.INTERACTIVE });
    expect(snap.tree.trim()).toBe('');
    expect(snap.leanSkipped ?? 0).toBeGreaterThan(0);
  });

  it('keeps a real control with no role, when it has one', () => {
    document.body.innerHTML = `<button data-testid="go">Go</button>`;
    expect(buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree).toContain('Go');
  });

  // A testid does not put an element into `full` either, and does not name one there.
  //
  // Naming testid-bearing generics and minting a ref for them read well in isolation — a bare
  // `- generic` is visible and unaddressable — but `full` is the DEFAULT mode and the price is paid
  // on every snapshot. Measured A/B on the bench app's dashboard, same view, same build otherwise:
  // 65 nodes and 622 tokens with it, 58 nodes and 540 without. +15% on the most-called read, for
  // handles the caller almost always already knows.
  //
  // `reticle_query { by: "testid" }` addresses these directly and cost 31 tokens for one element,
  // which is the right tool for a value you want to ASSERT on rather than drive.
  it('does not add a testid-only container to full mode', () => {
    document.body.innerHTML = `<div data-testid="area-chart"><svg></svg></div>`;
    expect(buildSnapshot({ mode: SnapshotMode.FULL }).tree).not.toContain('area-chart');
  });

  // Content is never lost: a div whose only content is text still shows that text.
  it('still shows the text of a text-only testid div', () => {
    document.body.innerHTML = `<div data-testid="kpi-deploys">40</div>`;
    expect(buildSnapshot({ mode: SnapshotMode.FULL }).tree).toContain('40');
  });

  // An element with a real accessible name is untouched by any of this.
  it('keeps a named generic in full mode', () => {
    document.body.innerHTML = `<div aria-label="Reticle agent session"><span>x</span></div>`;
    expect(buildSnapshot({ mode: SnapshotMode.FULL }).tree).toContain('Reticle agent session');
  });

  it('still excludes ordinary content, so the mode stays lean', () => {
    document.body.innerHTML = `<p>a paragraph</p><span>a span</span>`;
    expect(buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree.trim()).toBe('');
  });
});
