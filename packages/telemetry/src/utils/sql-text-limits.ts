import { dialectOf, scanSql } from './sql-scanner';

/** Rows after the first a VALUES list needs before they are collapsed: two rows stay as is. */
const MIN_COLLAPSED = 2;

/** `db.query.text`'s length when `maxQueryTextLength` is unset. */
export const DEFAULT_MAX_QUERY_TEXT = 2048;

/**
 * `text` with the row groups after a VALUES beyond the first collapsed into a count, when
 * there are three rows or more:
 * `VALUES ($1, $2), ($3, $4), ($5, $6)` reads `VALUES ($1, $2), …2 more rows`. A bulk insert
 * would otherwise record every row's placeholders. The count reads as one word (`…2`), so
 * sanitizing the text afterwards keeps it. One pass, linear in the length of the text.
 */
export function collapseValues(text: string, system?: string): string {
  const parts: string[] = [];
  let from = 0;
  /** 0: looking for VALUES; 1: before the first group; 2: in a group; 3: between groups. */
  let state = 0;
  let depth = 0;
  /** Where the groups after the first start (after its closing parenthesis), and how many. */
  let restStart = -1;
  let restEnd = -1;
  let rows = 0;
  let first = true;

  const flush = () => {
    if (rows >= MIN_COLLAPSED) {
      parts.push(text.slice(from, restStart), `, …${rows} more rows`);
      from = restEnd;
    }

    state = 0;
    rows = 0;
    restStart = -1;
  };

  scanSql(text, dialectOf(system), (token, start, end) => {
    const value = token === 'other' ? text[start]! : '';

    if (state === 0) {
      if (
        token === 'word' &&
        end - start === 6 &&
        text.slice(start, end).toUpperCase() === 'VALUES'
      ) {
        state = 1;
        first = true;
      }

      return;
    }

    if (state === 2) {
      if (value === '(') depth++;
      else if (value === ')' && --depth === 0) {
        state = 3;

        if (first) {
          first = false;
          restStart = end;
        } else {
          rows++;
          restEnd = end;
        }
      }

      return;
    }

    // Before a group, or between two: whitespace, comments and commas are skipped.
    if (token === 'comment' || (token === 'other' && /\s/.test(value))) return;

    if (value === ',' && state === 3) return;

    if (value === '(') {
      state = 2;
      depth = 1;

      return;
    }

    flush();
  });

  flush();

  if (parts.length === 0) return text;

  parts.push(text.slice(from));

  return parts.join('');
}

/**
 * `text` cut to at most `max` characters, the `…` included, at the last space or comma
 * before the limit when one is near. Shorter text is returned as is, unless `shortened` (it
 * was cut earlier): then it is marked too.
 */
export function capText(text: string, max: number, shortened = false): string {
  if (text.length <= max && !shortened) return text;

  // Shortened already (before sanitizing): marked, within max with the mark.
  if (text.length < max) return `${text}…`;

  let cut = max - 1;
  const floor = Math.max(0, cut - 64);

  for (let i = cut; i > floor; i--)
    if (text[i] === ' ' || text[i] === ',') {
      cut = i;
      break;
    }

  return `${text.slice(0, cut)}…`;
}
