/**
 * Whether `source` ends inside a template literal: an odd number of unescaped backticks
 * outside quoted strings and comments. Expressions inside `${...}` are scanned as template
 * text, which is enough to tell whether the input goes on to another line.
 */
export function hasOpenTemplate(source: string): boolean {
  let state: 'code' | "'" | '"' | '`' | 'line' | 'block' = 'code';

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (state === 'code') {
      if (ch === '/' && next === '/') state = 'line';
      else if (ch === '/' && next === '*') state = 'block';
      else if (ch === "'" || ch === '"' || ch === '`') state = ch;
    } else if (state === 'line') {
      if (ch === '\n') state = 'code';
    } else if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        i++;
      }
    } else if (ch === '\\') i++;
    else if (ch === state || (ch === '\n' && state !== '`')) state = 'code';
  }

  return state === '`';
}
