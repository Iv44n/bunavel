// The REPL's parts on their own: the evaluator (and the Bun.Transpiler replMode output it
// relies on, which is probed rather than documented), completion, methods(), stack trimming,
// the globals it installs and the history file.
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { INCOMPLETE, ReplEvaluator } from '../packages/http/src/repl/repl-evaluator';
import { ReplGlobals } from '../packages/http/src/repl/repl-globals';
import { ReplHistory } from '../packages/http/src/repl/repl-history';
import { classGlobals } from '../packages/http/src/repl/utils/class-globals';
import { completeInput } from '../packages/http/src/repl/utils/complete-input';
import { declaresLast } from '../packages/http/src/repl/utils/declares-last';
import { hasOpenTemplate } from '../packages/http/src/repl/utils/has-open-template';
import { isIncompleteInput } from '../packages/http/src/repl/utils/is-incomplete-input';
import { listMethods } from '../packages/http/src/repl/utils/list-methods';
import { trimStack } from '../packages/http/src/repl/utils/trim-stack';
import { tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-repl-units-');
const scope = globalThis as Record<string, unknown>;
const declared = ['replA', 'replB', 'ReplBox', 'replTwice', 'replP', 'replQ', '_', '_error'];

afterAll(() => {
  for (const name of declared) Reflect.deleteProperty(globalThis, name);

  cleanup();
});

describe('ReplEvaluator', () => {
  const evaluator = new ReplEvaluator();

  const run = (source: string) => {
    const code = evaluator.compile(source);

    if (code === INCOMPLETE) throw new Error(`incomplete: ${source}`);

    return evaluator.evaluate(code);
  };

  test('an expression gives its value; a statement gives undefined', async () => {
    expect(await run('1 + 2')).toBe(3);
    expect(await run('for (const i of [1]) { i }')).toBeUndefined();
    expect(await run('')).toBeUndefined();
  });

  test('top-level await, and a promise value is awaited', async () => {
    expect(await run('await Promise.resolve(5)')).toBe(5);
    expect(await run('Promise.resolve(6)')).toBe(6);
  });

  test('declarations of every kind outlive the input; TypeScript is stripped', async () => {
    await run('const replA: number = 1');
    await run('let replB = replA + 1');
    await run('class ReplBox { v = 3 }');
    await run('function replTwice(n: number) { return n * 2 }');
    await run('const { replP, replQ } = { replP: 4, replQ: 5 }');
    expect(await run('replTwice(replA + replB + new ReplBox().v + replP + replQ)')).toBe(30);
    // A const can be declared again, as in other REPLs.
    expect(await run('const replA = 10')).toBe(10);
  });

  test('an object literal on its own is a value, not a block', async () => {
    expect(await run('{ a: 1 }')).toEqual({ a: 1 });
  });

  test('after dispose(), a late result leaves _ and _error alone', async () => {
    const late = new ReplEvaluator();
    const resolved = late.evaluate(late.compile('await Bun.sleep(10); "late"') as string);
    const rejected = late.evaluate(late.compile('await Bun.sleep(10); throw 1') as string);

    scope._ = 'kept';
    scope._error = 'kept';
    late.dispose();
    expect(await resolved).toBe('late');
    await expect(rejected).rejects.toBe(1);
    expect([scope._, scope._error]).toEqual(['kept', 'kept']);
  });

  test('_ holds the last value, _error the last error', async () => {
    await run('"last"');
    expect(scope._).toBe('last');
    await expect(run('throw new RangeError("bad")')).rejects.toThrow('bad');
    expect(scope._error).toBeInstanceOf(RangeError);
  });

  test('unfinished input is INCOMPLETE; invalid input is a SyntaxError', () => {
    for (const source of ['foo(', '[1,', 'if (x) {', '`abc', '/* note', 'const a = 1,'])
      expect(evaluator.compile(source)).toBe(INCOMPLETE);

    expect(() => evaluator.compile('a b')).toThrow(SyntaxError);
    // A quoted string can't go on to the next line.
    expect(() => evaluator.compile('"abc')).toThrow(SyntaxError);
  });
});

test('isIncompleteInput reads nested transpiler errors', () => {
  const nested = { errors: [{ message: 'Expected identifier but found end of file' }] };

  expect(isIncompleteInput('x', nested)).toBe(true);
  expect(isIncompleteInput('x', new Error('Unexpected token'))).toBe(false);
});

test('declaresLast: a declaration last prints nothing, an expression last does', () => {
  const evaluator = new ReplEvaluator();
  const declares = (source: string) => declaresLast(evaluator.compile(source) as string);

  for (const source of [
    'const a = 1',
    'let { b } = c',
    'const [d, e] = f',
    'let x, y = 2',
    'class E {}',
    "import { join } from 'node:path'",
    'import * as ns from "node:path"',
    'const r = await get(1)',
    'a + 1; const z = 3',
  ])
    expect([source, declares(source)]).toEqual([source, true]);

  for (const source of [
    'const a = 1; a + 1',
    'a = 1',
    'a == 1',
    '({ value: 1 })',
    '{ a: 1 }',
    "import('node:path')",
    '1',
    // An `=` inside a string, template or regex is no assignment; `[a, a].length ...` is no pattern.
    'const a = [1]; [a, a].length ? "p=q" : ""',
    "const s = 1; ['k=v'].join()",
    'const t = 1; `${t}=x`',
    'const u = 1; /a=b/.test("a=b")',
  ])
    expect([source, declares(source)]).toEqual([source, false]);

  // Known limit, pinned: reassigning a name the same input declared reads as a declaration.
  expect(declares('let k = 1; k = 9')).toBe(true);
});

test('hasOpenTemplate counts backticks outside strings and comments', () => {
  expect(hasOpenTemplate('`abc')).toBe(true);
  expect(hasOpenTemplate('`a${b}c` + `d')).toBe(true);
  expect(hasOpenTemplate('`abc`')).toBe(false);
  expect(hasOpenTemplate('"a`b')).toBe(false);
  expect(hasOpenTemplate("'`' + \"abc")).toBe(false);
  expect(hasOpenTemplate('// `\nx')).toBe(false);
  expect(hasOpenTemplate('/* ` */ 1')).toBe(false);
  expect(hasOpenTemplate('`a\\`b')).toBe(true);
});

test('an unterminated quote next to a closed template is an error, not more input', () => {
  const evaluator = new ReplEvaluator();

  expect(() => evaluator.compile('`ok` + "abc')).toThrow(SyntaxError);
  expect(() => evaluator.compile("'`' + \"abc")).toThrow(SyntaxError);
  expect(evaluator.compile('"x" + `abc')).toBe(INCOMPLETE);
});

describe('completeInput', () => {
  test('dot commands at the start of a line', () => {
    expect(completeInput('.e')).toEqual([['.exit'], '.e']);
    expect(completeInput('.')).toEqual([['.break', '.exit', '.help'], '.']);
  });

  test('globals and property paths, sorted', () => {
    scope.replCompletion = { alpha: 1, alps: 2, beta: 3 };

    try {
      expect(completeInput('replCompl')).toEqual([['replCompletion'], 'replCompl']);
      expect(completeInput('x + replCompletion.al')).toEqual([
        ['replCompletion.alpha', 'replCompletion.alps'],
        'replCompletion.al',
      ]);
      expect(completeInput('replCompletion.missing.x')).toEqual([[], 'replCompletion.missing.x']);
      // After a call, an index or `?.`, finding the object would run code: nothing offered.
      expect(completeInput('get(X).he')).toEqual([[], 'he']);
      expect(completeInput('list[0].replCompl')).toEqual([[], 'replCompl']);
      expect(completeInput('a?.replCompl')).toEqual([[], 'replCompl']);
    } finally {
      Reflect.deleteProperty(globalThis, 'replCompletion');
    }
  });
});

describe('listMethods', () => {
  class Base {
    shared() {}
    base() {}
  }

  class Child extends Base {
    own = () => 1;
    override shared() {}
    child() {}
    get computed(): number {
      throw new Error('getters must not run');
    }
  }

  test('a class lists its prototype chain, each name once, getters left alone', () => {
    expect(listMethods(Child)).toEqual(['shared', 'child', 'base']);
  });

  test('an instance lists its own function fields first', () => {
    expect(listMethods(new Child())).toEqual(['own', 'shared', 'child', 'base']);
  });

  test('a plain object lists its functions', () => {
    expect(listMethods({ a: () => 1, b: 2 })).toEqual(['a']);
  });

  test('a primitive is refused', () => {
    expect(() => listMethods('x')).toThrow('methods(): pass an instance or a class');
  });
});

test('classGlobals skips names taken by a global or shared by two classes', () => {
  class Unique {}
  class Twin {}
  const OtherTwin = class {};

  Object.defineProperty(OtherTwin, 'name', { value: 'Twin' });

  class Request {}
  const ref = (type: Function, tokens: unknown[]) => ({
    type,
    records: new Map(tokens.map((t) => [t, {}])),
    controllers: [],
  });
  const modules = [
    ref(class AModule {}, [Unique, Twin, Request, Symbol('internal')]),
    ref(class BModule {}, [OtherTwin, Unique]),
  ] as unknown as Parameters<typeof classGlobals>[0];

  expect(Object.keys(classGlobals(modules)).sort()).toEqual(['AModule', 'BModule', 'Unique']);
});

test('trimStack drops the REPL frames and the source excerpt', () => {
  const error = new Error('boom');

  error.stack = [
    'repl:2',
    '  throw new Error("boom");',
    '         ^',
    '',
    'Error: boom',
    '    at <anonymous> (repl:2:18)',
    '    at runInThisContext (unknown:1:1)',
    '    at evaluate (/app/node_modules/bunavel/src/internal/http/repl/repl-evaluator.ts:45:31)',
  ].join('\n');
  expect(trimStack(error)).toBe('Error: boom\n    at <anonymous> (repl:2:18)');

  const bare = new TypeError('no stack');

  bare.stack = undefined;
  expect(trimStack(bare)).toBe('TypeError: no stack');
});

test('ReplGlobals restores what it replaced and removes what it added', () => {
  scope.replExisting = 'before';
  const globals = new ReplGlobals();

  globals.install({ replExisting: 'during', replAdded: 1 });
  expect(scope.replExisting).toBe('during');
  expect(scope.replAdded).toBe(1);
  globals.restore();
  expect(scope.replExisting).toBe('before');
  expect('replAdded' in globalThis).toBe(false);
  Reflect.deleteProperty(globalThis, 'replExisting');
});

describe('ReplHistory', () => {
  test('a missing file is an empty history', async () => {
    expect((await ReplHistory.load(join(dir, 'none'), 10)).entries).toEqual([]);
  });

  test('load() gives the newest first, at most size; save() writes the oldest first', async () => {
    const file = join(dir, 'h');

    writeFileSync(file, 'a\n\nb\nc\n');
    const history = await ReplHistory.load(file, 2);

    expect(history.entries).toEqual(['c', 'b']);
    history.save(['d', 'c', 'b']);
    await history.flush();
    expect(readFileSync(file, 'utf8')).toBe('c\nd\n');
  });

  test('a file with wider permissions is made owner-only before it is written', async () => {
    const file = join(dir, 'wide');

    writeFileSync(file, 'old\n');
    chmodSync(file, 0o644);
    const history = await ReplHistory.load(file, 10);

    history.save(['new', 'old']);
    await history.flush();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).toBe('old\nnew\n');
  });
});
