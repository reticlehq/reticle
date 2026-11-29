import { useState } from 'react';

/**
 * False verdicts that agents reported from the field, each beside a control (#2449).
 *
 *  - Covered: a dialog covers a button. A person cannot click it, so the click must not reach the
 *    app (#2436). Control: a button that a fixed bottom bar covers until it is scrolled into view.
 *    A person can click it, so the click must pass (#2317).
 *  - Secret: a password typed key by key must not be saved in a flow file (#2430). Control: a
 *    name typed the same way is saved.
 */
const BOTTOM_BAR_HEIGHT = 64;
/** Enough height to put the second button below the fold of any test viewport. */
const BELOW_FOLD_SPACER = 1600;

export function FieldVerdicts(): React.ReactElement {
  const [covered, setCovered] = useState(0);
  const [below, setBelow] = useState(0);

  return (
    <div className="view">
      <div className="panel panel-pad" style={{ maxWidth: 560 }}>
        <h3>Covered</h3>
        <div style={{ position: 'relative' }}>
          <button data-testid="fv-covered" onClick={() => setCovered((n) => n + 1)}>
            Review and sign
          </button>
          {/* The defect a person sees: a dialog over the button. */}
          <div
            role="dialog"
            aria-label="Reports and AI"
            data-testid="fv-cover"
            style={{ position: 'absolute', inset: -8, background: 'rgba(0,0,0,0.6)' }}
          >
            Reports and AI
          </div>
        </div>
        <output data-testid="fv-covered-count">Signed: {covered}</output>
      </div>

      <div className="panel panel-pad" style={{ maxWidth: 560 }}>
        <h3>Secret</h3>
        <label>
          Name <input data-testid="fv-name" name="fv-name" />
        </label>
        <label>
          Password <input data-testid="fv-password" name="fv-password" type="password" />
        </label>
      </div>

      <div style={{ height: BELOW_FOLD_SPACER }} />
      <div className="panel panel-pad" style={{ maxWidth: 560 }}>
        <button data-testid="fv-below" onClick={() => setBelow((n) => n + 1)}>
          Save the draft
        </button>
        <output data-testid="fv-below-count">Saved: {below}</output>
      </div>
      <div style={{ height: BOTTOM_BAR_HEIGHT * 2 }} />
      <nav
        data-testid="fv-bottom-bar"
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          height: BOTTOM_BAR_HEIGHT,
          background: '#222',
          color: '#fff',
        }}
      >
        Bottom navigation
      </nav>
    </div>
  );
}
