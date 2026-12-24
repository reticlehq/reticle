/**
 * One line of a `.env` file. Every reader and writer of a `.env` variable uses this function, so they
 * agree on which line sets it.
 */

interface DotEnvPair {
  readonly key: string;
  readonly value: string;
}

/** A shell can also read a file whose lines start with `export`. */
export const EXPORT_PREFIX = /^export\s+/;
/** A `#` starts a comment only at the start or after a space, so the value `ab#cd` stays whole. */
const COMMENT_START = /(?:^|\s)#/;

function valueOf(raw: string): string {
  const quote = raw[0];
  if ('"' === quote || "'" === quote) {
    const close = raw.indexOf(quote, 1);
    if (
      close > 0 &&
      raw
        .slice(close + 1)
        .trimStart()
        .startsWith('#')
    ) {
      return raw.slice(1, close);
    }
    if (raw.length >= 2 && raw.endsWith(quote)) {
      return raw.slice(1, -1);
    }
  }
  const comment = raw.search(COMMENT_START);
  return -1 === comment ? raw : raw.slice(0, comment).trimEnd();
}

/**
 * The variable that a line sets, or undefined for a blank line, a comment or a line with no key.
 *
 * It allows `export`, quotes and a comment after the value. It does not expand variables, and it
 * does not read a value that continues on the next line.
 */
export function dotEnvPair(line: string): DotEnvPair | undefined {
  const text = line.trim();
  const eq = text.indexOf('=');
  if (text.startsWith('#') || eq <= 0) {
    return undefined;
  }
  return {
    key: text.slice(0, eq).trimEnd().replace(EXPORT_PREFIX, ''),
    value: valueOf(text.slice(eq + 1).trim()),
  };
}
