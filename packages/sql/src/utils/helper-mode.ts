/**
 * How Bun.sql expands a helper (`sql(user)`, `sql([1, 2])`): decided, as Bun decides it, by the
 * keyword nearest before it, quoted text and comments skipped. `insert`: a column list and
 * `VALUES` rows. `update`: ` SET ` and assignments (`UPDATE t ${sql(o)}`, `DO UPDATE
 * ${sql(o)}`). `updateSet`: assignments only (after `SET`, or `ON DUPLICATE KEY UPDATE`).
 * `list`: `(…)` (after `IN`; Bun refuses a helper anywhere else).
 */
export type HelperMode = 'insert' | 'update' | 'updateSet' | 'list';

const isWordStart = (c: string): boolean => /[A-Za-z_]/.test(c);
const isWord = (c: string): boolean => /\w/.test(c);

/** Where the quoted text or comment starting at `i` ends, or `i` when none starts there. */
function skipped(text: string, i: number): number {
  const c = text[i]!;

  if (c === "'" || c === '"' || c === '`') {
    const end = text.indexOf(c, i + 1);

    return end === -1 ? text.length : end + 1;
  }

  if (c === '-' && text[i + 1] === '-') {
    const end = text.indexOf('\n', i);

    return end === -1 ? text.length : end + 1;
  }

  if (c === '/' && text[i + 1] === '*') {
    const end = text.indexOf('*/', i + 2);

    return end === -1 ? text.length : end + 2;
  }

  return i;
}

/** The mode of a helper written after `text` (the statement so far). One pass over it. */
export function helperMode(text: string): HelperMode {
  let mode: HelperMode = 'list';
  let previous = '';
  let beforePrevious = '';

  for (let i = 0; i < text.length;) {
    const past = skipped(text, i);

    if (past !== i) {
      i = past;
      continue;
    }

    if (!isWordStart(text[i]!)) {
      i++;
      continue;
    }

    let end = i + 1;

    while (end < text.length && isWord(text[end]!)) end++;

    const word = end - i <= 9 ? text.slice(i, end).toLowerCase() : '';

    if (word === 'insert') mode = 'insert';
    else if (word === 'set') mode = 'updateSet';
    else if (word === 'in' || word === 'where') mode = 'list';
    else if (word === 'update')
      mode = previous === 'key' && beforePrevious === 'duplicate' ? 'updateSet' : 'update';

    if (word) {
      beforePrevious = previous;
      previous = word;
    }

    i = end;
  }

  return mode;
}
