'use client';
import { useState } from 'react';

/** What the grid's paste handler saw, for the e2e spec to read. */
interface PasteSeen {
  clipboardEvent: boolean;
  ownClipboardData: boolean;
  text: string;
}

declare global {
  interface Window {
    pasteSeen?: PasteSeen;
  }
}

const EMPTY_CELLS: string[][] = [
  ['', ''],
  ['', ''],
];

/**
 * A spreadsheet grid that takes a paste of tab-separated text, for the e2e proof of the `paste`
 * action (#2285).
 *
 * The unit tests run in jsdom, which has no `ClipboardEvent` and no `DataTransfer`, so they install
 * a stand-in. This page answers the questions only a real browser can: the event is a real
 * `ClipboardEvent`, its `clipboardData` came from the constructor, and the grid reads the rows and
 * the columns from it. The plain input has no paste handler, so it shows the default insert.
 *
 * This route is a fixture and is not linked from the home page, so no other spec's snapshot of the
 * app changes. `apps/e2e/specs/paste-grid-test.mjs` drives it.
 */
export default function PasteGridPage(): React.ReactElement {
  const [cells, setCells] = useState<string[][]>(EMPTY_CELLS);
  const [status, setStatus] = useState('Nothing pasted');

  const onPaste = (event: React.ClipboardEvent<HTMLDivElement>): void => {
    const native = event.nativeEvent;
    const text = event.clipboardData.getData('text/plain');
    window.pasteSeen = {
      clipboardEvent: native instanceof ClipboardEvent,
      ownClipboardData: Object.prototype.hasOwnProperty.call(native, 'clipboardData'),
      text,
    };
    event.preventDefault();
    const rows = text.split('\n').map((row) => row.split('\t'));
    setCells(EMPTY_CELLS.map((row, r) => row.map((_, c) => rows[r]?.[c] ?? '')));
    setStatus(`Pasted ${String(rows.length)} rows`);
  };

  return (
    <main>
      <h1>Paste grid</h1>
      <div role="grid" tabIndex={0} data-testid="paste-grid" onPaste={onPaste}>
        {cells.map((row, r) => (
          <div role="row" key={`row-${String(r)}`}>
            {row.map((value, c) => (
              <div
                role="gridcell"
                key={`cell-${String(r)}-${String(c)}`}
                data-testid={`cell-${String(r)}-${String(c)}`}
              >
                {value}
              </div>
            ))}
          </div>
        ))}
      </div>
      <p data-testid="paste-status">{status}</p>
      <label>
        Note
        <input data-testid="paste-field" defaultValue="" />
      </label>
    </main>
  );
}
