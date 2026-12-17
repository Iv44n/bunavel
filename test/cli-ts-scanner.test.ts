// The CLI's tokenizer (used by `generate`'s module registrar, the config loader and the release
// assembly): template interpolations are scanned as code, and `/` after a postfix operator
// divides.
import { expect, test } from 'bun:test';
import { tokenize } from '../packages/cli/src/utils/ts-scanner';

const kinds = (src: string) => tokenize(src).map((t) => `${t.kind}:${t.text}`);

test('strings, regexes, comments and templates inside ${...} hold any character', () => {
  const src = [
    "const a = `${s.replace(/^\\.\\//, '')}`;",
    "const b = `${n.replace(/([\"\\\\])/g, '\\\\$1')}`;",
    "const c = `${x ? `in ${'}'}` : '`'}`;",
    "const d = 'after';",
  ].join('\n');
  const tokens = tokenize(src);

  expect(tokens.filter((t) => t.kind === 'template')).toHaveLength(3);
  expect(tokens.at(-2)).toMatchObject({ kind: 'string', text: "'after'" });
});

test('`/` after a postfix !, ++ or -- divides, inside and outside templates', () => {
  for (const src of [
    'const a = x! / 2; const b = y / 3;',
    'const a = i++ / 2; const b = j / 3;',
    'const a = i-- / 2; const b = j / 3;',
    'const a = f()! / 2; const b = g[0]! / 3;',
    'const a = `${x! / 2} and ${y / 3}`;',
    'const a = `${i++ / 2}`; const b = `${j-- / 2}`;',
  ]) {
    expect([src, kinds(src).filter((k) => k.startsWith('regex'))]).toEqual([src, []]);
  }

  // A real regex after a prefix operator or keyword stays one.
  expect(kinds('if (!/x/.test(s)) return /y/;').filter((k) => k.startsWith('regex'))).toEqual([
    'regex:/x/',
    'regex:/y/',
  ]);
});

test('a `/` the heuristic misreads inside ${...} still ends at its `}`', () => {
  // `)` then `/`: division; a lone `/` the heuristic takes for a regex falls back to punctuation.
  const tokens = tokenize("const a = `${(a) / 2 + (b) / 3}`; const s = 'end';");

  expect(tokens.filter((t) => t.kind === 'template')).toHaveLength(1);
  expect(tokens.at(-2)).toMatchObject({ kind: 'string', text: "'end'" });
  expect(() => tokenize('const a = `${x = / 2}`;')).not.toThrow();
});
