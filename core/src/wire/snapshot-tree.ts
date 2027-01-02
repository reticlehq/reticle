/**
 * Reading the snapshot tree — the one line-per-element text format the browser emits.
 *
 * It lives in core because it is a WIRE format: the browser writes it, and several things on the
 * Node side read it back. It was previously a helper beside the MCP tool handlers, which made every
 * other reader import from the tool surface to parse a string the tool surface does not own — and a
 * directory guard caught exactly that the moment a second layer needed it.
 *
 * A line looks like:
 *
 *   - button "Pay $42.00" (ref=e4) [disabled]
 *
 * Only elements carrying a `ref` can be acted on, so only those are returned.
 */

/** One interactive element: its ref, and the line it came from with the ref taken out. */
export interface InteractiveItem {
  ref: string;
  desc: string;
}

const REF = /\(ref=(e\d+)\)/;

/**
 * Written right after the ref of a native `<select>`. The role cannot say it: a custom list has the
 * role `combobox` too, and its options are real things to click.
 */
export const NATIVE_SELECT_MARK = '[native-select]';

/** The start of an option's line, after its indent. */
const OPTION_LINE = '- option ';

/** One control: an interactive element, and how many options of a native select it stands for. */
export interface ControlItem extends InteractiveItem {
  /** The options left out of the list. A caller that reports coverage must say so (0 for the rest). */
  skippedOptions: number;
}

/**
 * Parse interactive elements (those with refs) out of a snapshot tree.
 *
 * The description used to be built with a SECOND regex, `/\s*\(ref=e\d+\)/`, whose leading `\s*`
 * made it quadratic: on a line with a long run of whitespace the engine retries the unbounded
 * prefix at every position before failing the literal that follows. The tree is page-derived, so
 * that run is app-controlled, and CodeQL flagged it as a polynomial ReDoS on the release branch.
 *
 * `REF` has already located the token, so the description is the line with that exact span cut
 * out. The `\s*` was NOT redundant -- it ate the gap left behind when a ref sits mid-line, and two
 * pinned tests failed when it was dropped outright -- so the prefix is trimmed instead. `trimEnd`
 * is a string method: same result, linear, and one fewer regex to keep in step with the first.
 */
export function parseInteractive(tree: string): InteractiveItem[] {
  const items: InteractiveItem[] = [];
  for (const line of tree.split('\n')) {
    const match = REF.exec(line);
    if (match !== null) {
      const token = match[0];
      const at = line.indexOf(token);
      items.push({
        ref: match[1] ?? '',
        desc: `${line.slice(0, at).trimEnd()}${line.slice(at + token.length)}`.trim(),
      });
    }
  }
  return items;
}

/**
 * The controls of a snapshot tree, with a native `<select>` as ONE control.
 *
 * A script click on an option of a native select does not choose it, so its options are not
 * controls to press. They are counted on the select in `skippedOptions`, never dropped in silence.
 * A tree from an SDK that does not write the mark keeps every option as a control of its own.
 */
export function parseControls(tree: string): ControlItem[] {
  const controls: ControlItem[] = [];
  let select: { indent: number; item: ControlItem } | undefined;
  for (const line of tree.split('\n')) {
    const row = line.trimStart();
    const indent = line.length - row.length;
    if (select !== undefined && indent <= select.indent) {
      select = undefined;
    }
    if (select !== undefined && row.startsWith(OPTION_LINE)) {
      select.item.skippedOptions += 1;
      continue;
    }
    const [parsed] = parseInteractive(line);
    if (parsed === undefined) {
      continue;
    }
    const item: ControlItem = { ...parsed, skippedOptions: 0 };
    controls.push(item);
    if (line.includes(`(ref=${item.ref}) ${NATIVE_SELECT_MARK}`)) {
      select = { indent, item };
    }
  }
  return controls;
}
