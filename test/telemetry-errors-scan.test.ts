// The source context scanner over real code: every TypeScript file of the repo's packages
// is read line by line, carrying template and comment nesting, and must end balanced.
// A file that didn't would have its lines after the last balanced point shown as
// [redacted] (fail closed); this keeps that rare.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { renderLines } from '../packages/telemetry/src/errors/source-lines';
import { scanLiterals, type TemplateStack } from '../packages/telemetry/src/errors/source-scan';

const root = join(import.meta.dir, '..');

describe('source scanner over the repo', () => {
  test('every packages/*/src TypeScript file ends balanced', async () => {
    const unbalanced: string[] = [];
    let files = 0;

    for await (const file of new Bun.Glob('packages/*/src/**/*.{ts,tsx}').scan({ cwd: root })) {
      files++;
      const text = await Bun.file(join(root, file)).text();
      let stack: TemplateStack | null = [];

      for (const line of text.split(/\r?\n/)) {
        if (stack === null) break;

        stack = scanLiterals(line, stack).stack;
      }

      if (stack === null || stack.length > 0) unbalanced.push(`${file} ${JSON.stringify(stack)}`);
    }

    expect(files).toBeGreaterThan(300);
    expect(unbalanced).toEqual([]);
  });
});

/** Lines rendered as source context for an error on line `at` of `file`, all of them shown. */
function render(file: string, lines: string[], at = 1): string {
  return renderLines(lines, 1, lines.length, { file, line: at, column: 1 }).join('\n');
}

describe('JSX: from the first tag on, every line is masked', () => {
  const leaks: Array<[string, string[], string]> = [
    [
      'an apostrophe in JSX text',
      ["return <p>don't</p>, x('sk_live_SECRET1');"],
      'sk_live_SECRET1',
    ],
    [
      'two apostrophes around a string',
      ["<p>it's</p>, x('hunter2 password'), <p>it's</p>;"],
      'hunter2',
    ],
    [
      'a URL in JSX text read as a comment',
      ["<p>See https://x.dev</p>, connect('hunter2 password');"],
      'hunter2',
    ],
    [
      'a template opened after JSX text',
      ["const v = <p>don't</p>, t = `", 'my secret text here', '`;'],
      'my secret text here',
    ],
    [
      'JSX text on a line of its own',
      ['return (', '  <div>', '    the key is hunter2', '  </div>', ');'],
      'hunter2',
    ],
  ];

  for (const [label, lines, secret] of leaks) {
    for (const ext of ['tsx', 'jsx', 'js'])
      test(`${label} (.${ext})`, () => {
        expect(render(`/app/view.${ext}`, lines)).not.toContain(secret);
      });
  }

  test('the lines above the first tag are shown; the tag line and after are masked', () => {
    const text = render('/app/view.tsx', [
      "import { x } from './x';",
      'export function View() {',
      "  return <p title='t'>hi</p>;",
      '}',
    ]);

    expect(text).toContain("import { x } from '[redacted]';");
    expect(text).toContain('export function View() {');
    expect(text).toContain('3 |   [redacted]');
    expect(text).toContain('4 | [redacted]');
  });

  test('a .ts file is read as code: generics do not mask it', () => {
    const text = render('/app/list.ts', ['const xs: Array<string> = [];', "const k = 'secret';"]);

    expect(text).toContain('const xs: Array<string> = [];');
    expect(text).toContain("const k = '[redacted]';");
  });
});

describe('the scanner loses track: the stack is null', () => {
  test('a quote left open at the line end, without a backslash', () => {
    expect(scanLiterals("return <p>don't</p>, x('sk_live_SECRET1');").stack).toBeNull();
    expect(scanLiterals('const ok = \'a\', b = "c";').stack).toEqual([]);
  });

  test('in a .ts file too, the line and everything after it are masked', () => {
    const text = render('/app/odd.ts', ["const a = it's;", "x('hunter2 password');"]);

    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('it');
  });

  test('a regex after `)` holding a backtick does not open a phantom template', () => {
    const lines = ['if (x) /`/.test(s);', 'const t = `', 'template body secret', '`;'];

    expect(scanLiterals(lines[0]!).stack).toBeNull();
    expect(render('/app/re.ts', lines)).not.toContain('template body secret');
  });

  test('a division after `)` is still a division', () => {
    expect(scanLiterals("const r = (a + b) / 2; const s = 'x';")).toEqual({
      literals: [[34, 35]],
      stack: [],
      ambiguous: false,
    });
  });

  test('`!` that is a not starts a regex: the quotes in it are not strings', () => {
    expect(scanLiterals("if (!/[{}']/.test(s)) return 'v';").stack).toEqual([]);
  });
});

describe('a string continued by a trailing backslash', () => {
  const lines = [
    "const k = 'abc \\",
    '  hunter2 is the password \\',
    "  tail';",
    'const after = 1;',
  ];

  test('is followed across lines', () => {
    expect(scanLiterals(lines[0]!).stack).toEqual([-3]);
    expect(scanLiterals(lines[1]!, [-3]).stack).toEqual([-3]);
    expect(scanLiterals(lines[2]!, [-3])).toEqual({
      literals: [[0, 6]],
      stack: [],
      ambiguous: false,
    });
    expect(scanLiterals('const d = "x \\', []).stack).toEqual([-4]);
  });

  test('its lines are redacted, and the code after it is shown', () => {
    const text = render('/app/cont.ts', lines);

    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('tail');
    expect(text).toContain("1 | const k = '[redacted]");
    expect(text).toContain("3 | [redacted]';");
    expect(text).toContain('4 | const after = 1;');
  });
});

test('a JSX closing tag is not a regex: the strings after it are still strings', () => {
  const line = '<b title="x">u</b>; const k = \'secret-attr\';';
  const { literals, stack } = scanLiterals(line);

  expect(stack).toEqual([]);
  expect(literals.map(([s, e]) => line.slice(s, e))).toEqual(['x', 'secret-attr']);
  // A quote between `</` and the next `/`: a closing tag, or `a < /'/`? The reading stops.
  expect(scanLiterals('<a href="x">t</a><b title="y">u</b>;').stack).toBeNull();
});

describe('second review: more ways to lose track', () => {
  test('a file without an extension may hold JSX', () => {
    const line = "return <p>it's</p>, x('hunter2 password'), <p>it's</p>;";

    for (const file of ['/a/view', '/a/view.vue', '/a/view.mdx'])
      expect(render(file, [line])).not.toContain('hunter2');

    for (const file of ['/a/x.ts', '/a/x.mts', '/a/x.cts', '/a/x.mjs', '/a/x.cjs'])
      expect(render(file, ['const xs: Array<string> = [];'])).toContain('Array<string>');
  });

  test('a JSX tag named with a non-ASCII letter starts the masking', () => {
    const lines = [
      'const v = (',
      '  <Überschrift>',
      "    it's 'hunter2 password' isn't",
      '  </Überschrift>',
      ');',
    ];

    expect(render('/a/v.tsx', lines)).not.toContain('hunter2');
  });

  test('a comment after a division that may have been a regex hides no backtick', () => {
    const lines = ['if (x) /\\/\\//.test(s) ? 1 : f(`', 'hidden template body two', '`);'];

    expect(scanLiterals(lines[0]!).stack).toBeNull();
    expect(render('/app/c.ts', lines)).not.toContain('hidden template body two');
  });

  test('two regexes holding a quote do not restore quote parity', () => {
    const lines = [
      "const r = a < /'/.test(x) && f('secret three') && b < /'/.test(y);",
      "export default /'/.test(s) && f('secret four') && /'/.test(t);",
    ];

    for (const line of lines) {
      const text = render('/app/r.ts', [line]);

      expect(text).not.toContain('secret three');
      expect(text).not.toContain('secret four');
    }

    expect(scanLiterals(lines[0]!).stack).toBeNull();
  });
});
