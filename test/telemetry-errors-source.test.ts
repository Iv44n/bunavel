// Source context on exception events (tracing.errors.sourceContext): the lines around the
// top app frames, read from TypeScript Bun runs directly, or through a bundle's source map
// (linked, inline, external, without sourcesContent). Bun maps the frames of a
// `--target=bun` bundle itself, but not of a `--target=node` (or browser) one: those are
// resolved here. Redacted; only files under the root, never dotfiles, never node_modules.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module } from 'bunavel';
import {
  InMemorySpanExporter,
  Telemetry,
  TelemetryModule,
  trace,
  type ErrorTrackingOptions,
  type SpanAttributes,
} from 'bunavel/telemetry';

const CONTEXT = 'bunavel.exception.source_context';
const SOURCE = [
  '// A module that fails.', // 1
  'export function explode(): never {', // 2
  "  const apiKey = 'sk_live_abcdefgh12345678';", // 3
  '  void apiKey;', // 4
  "  throw new Error('exploded here');", // 5
  '}', // 6
  '', // 7
  // Enough text that an inline map's comment is longer than a few kilobytes.
  ...Array.from({ length: 120 }, (_, i) => `// filler line ${i} ${'.'.repeat(60)}`),
  '',
].join('\n');

let dir: string;
const opened: Array<{ close(): Promise<void> }> = [];

beforeAll(() => {
  // Real path: stacks name /private/var, not the /var symlink, on macOS.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'bunavel-source-context-')));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

const on = (): ErrorTrackingOptions => ({ sourceContext: { root: dir } });

/** Writes `text` under `name` (a fresh path per test: files are cached). */
function write(name: string, text = SOURCE): string {
  const path = join(dir, name);

  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);

  return path;
}

async function bundle(
  entry: string,
  out: string,
  sourcemap: 'linked' | 'inline' | 'external' | 'none',
  { target = 'node', minify = true }: { target?: 'node' | 'bun'; minify?: boolean } = {},
): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: join(dir, out),
    sourcemap,
    minify,
    target,
    // A --target=node bundle of code that uses Bun's APIs still runs on Bun.
    external: ['bun'],
  });

  if (!result.success) throw new AggregateError(result.logs, 'build failed');

  return result.outputs.find((o) => o.kind === 'entry-point')!.path;
}

/** The exception event's attributes when `error` is thrown inside a span. */
async function recorded(error: unknown, errors: ErrorTrackingOptions): Promise<SpanAttributes> {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [TelemetryModule.forRoot({ tracing: { exporter, errors }, metrics: false })],
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();
  expect(() =>
    trace.startActiveSpan('work', () => {
      throw error;
    }),
  ).toThrow();
  await app.get(Telemetry).forceFlush();

  return exporter.find('work')!.events.find((e) => e.name === 'exception')!.attributes!;
}

/** The attributes when the module at `path` throws. */
async function recordedFrom(path: string, errors = on()): Promise<SpanAttributes> {
  const { explode } = (await import(path)) as { explode: () => never };
  let error: unknown;

  try {
    explode();
  } catch (e) {
    error = e;
  }

  return recorded(error, errors);
}

/** An error whose stack names `frames` (as `bun dist/x.js` would leave a bundle's frames). */
function withStack(message: string, ...frames: string[]): Error {
  const error = new Error(message);

  error.stack = [`Error: ${message}`, ...frames.map((f) => `    at ${f}`)].join('\n');

  return error;
}

/** The generated position of the throw in a bundle (1-based line and column). */
function throwPosition(out: string): { line: number; column: number } {
  const lines = readFileSync(out, 'utf8').split('\n');
  const line = lines.findIndex((l) => l.includes('Error("exploded here")'));

  return { line: line + 1, column: lines[line]!.indexOf('Error("exploded here")') + 1 };
}

/** The error the bundle at `out` would throw when started as the entry file. */
function bundleError(out: string): Error {
  const { line, column } = throwPosition(out);

  return withStack('exploded here', `explode (${out}:${line}:${column})`);
}

describe('source context', () => {
  test('off by default: no context, no code.* attributes', async () => {
    const a = await recordedFrom(write('off/thrower.ts'), {});

    expect(a[CONTEXT]).toBeUndefined();
    expect(a['code.file.path']).toBeUndefined();
  });

  test('TypeScript run directly: the lines around the throw, secrets redacted', async () => {
    const path = write('direct/thrower.ts');
    const a = await recordedFrom(path);
    const context = a[CONTEXT] as string;

    expect(a['code.file.path']).toBe(path);
    expect(a['code.line.number']).toBe(5);
    expect(a['code.function.name']).toBe('explode');
    expect(context).toContain(`at explode (${path}:5:`);
    expect(context).toContain("> 5 |   throw new Error('[redacted]');");
    expect(context).toContain('  2 | export function explode(): never {');
    expect(context).not.toContain('sk_live_abcdefgh12345678');
    expect(context).toContain('[redacted]');
  });

  test('lines and frames options bound what is shown', async () => {
    const a = await recordedFrom(write('narrow/thrower.ts'), {
      sourceContext: { lines: 0, frames: 1, root: dir },
    });

    expect((a[CONTEXT] as string).split('\n')).toHaveLength(2); // the `at` line and the throw
  });

  for (const mode of ['linked', 'inline', 'external'] as const) {
    test(`a bundle's frame with a ${mode} source map: resolved to the original`, async () => {
      const source = write(`${mode}/src/thrower.ts`);
      const out = await bundle(source, `${mode}/dist`, mode);
      const a = await recordedFrom(out);

      expect(a['exception.stacktrace']).toContain(`${out}:`); // Bun left it unmapped
      expect(a['code.file.path']).toBe(source);
      expect(a['code.line.number']).toBe(5);
      expect(a[CONTEXT] as string).toContain("> 5 |   throw new Error('[redacted]');");
      expect(a[CONTEXT] as string).not.toContain('sk_live_abcdefgh12345678');
    });
  }

  test('a map without sourcesContent: the original file is read from disk', async () => {
    const source = write('no-content/src/thrower.ts');
    const out = await bundle(source, 'no-content/dist', 'external');
    const mapPath = `${out}.map`;
    const map = JSON.parse(readFileSync(mapPath, 'utf8')) as {
      sources: string[];
      sourcesContent?: unknown[];
    };

    map.sourcesContent = map.sources.map(() => null);
    writeFileSync(mapPath, JSON.stringify(map));
    const a = await recordedFrom(out);

    expect(a['code.file.path']).toBe(source);
    expect(a[CONTEXT] as string).toContain("> 5 |   throw new Error('[redacted]');");
  });

  test('a bundle without a map, or with a broken one: the generated line, cut', async () => {
    const out = await bundle(write('nomap/src/thrower.ts'), 'nomap/dist', 'none');
    const a = await recorded(bundleError(out), on());

    expect(a['code.file.path']).toBe(out);
    expect(a[CONTEXT] as string).toContain('throw Error(');
    expect((a[CONTEXT] as string).split('\n').every((l) => l.length < 300)).toBe(true);

    const broken = await bundle(write('broken/src/thrower.ts'), 'broken/dist', 'external');

    writeFileSync(`${broken}.map`, '{"version":3,"sources":["x"],"mappings":"!!!!"}');
    expect((await recorded(bundleError(broken), on()))['code.file.path']).toBe(broken);
  });

  test('started as the entry file, a bundle is resolved through its map', async () => {
    const fixture = join(import.meta.dir, 'fixtures', 'source-context-entry.ts');
    const out = await bundle(fixture, 'entry/dist', 'linked', { minify: false });
    const proc = Bun.spawn(['bun', out, join(dir, 'entry')], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const a = JSON.parse(stdout.trim().split('\n').at(-1)!) as SpanAttributes;

    expect(a['code.file.path']).toBe(fixture);
    expect(a['code.line.number']).toBe(8);
    expect(a[CONTEXT] as string).toMatch(/> +8 \|   throw new Error\('\[redacted\]'\);/);
  });

  test('a --target=bun bundle: Bun maps the frame, the source is read from disk', async () => {
    const source = write('bun-target/src/thrower.ts');
    const out = await bundle(source, 'bun-target/dist', 'linked', { target: 'bun' });
    const a = await recordedFrom(out);

    expect(a['code.file.path']).toBe(source);
    expect(a[CONTEXT] as string).toContain("> 5 |   throw new Error('[redacted]');");
  });

  test('relative frames (a compiled binary) are read under the root', async () => {
    write('compiled/src/thrower.ts');
    const a = await recorded(
      withStack('exploded here', 'explode (compiled/src/thrower.ts:5:9)'),
      on(),
    );

    expect(a['code.file.path']).toBe(join(dir, 'compiled/src/thrower.ts'));
    expect(a[CONTEXT] as string).toContain('> 5 |');
  });

  test('a bundled frame that maps into node_modules is skipped', async () => {
    write('bundled-dep/node_modules/dep/index.ts');
    const entry = write('bundled-dep/src/app.ts', "export { explode } from 'dep';\n");
    const out = await bundle(entry, 'bundled-dep/dist', 'linked');
    const a = await recorded(bundleError(out), on());

    expect(a['code.file.path']).toBeUndefined();
    expect(a[CONTEXT]).toBeUndefined();
  });

  test('the top frame unreadable: code.* still names it, not a caller', async () => {
    const caller = write('unreadable/caller.ts');
    const a = await recorded(
      withStack('x', `gone (${join(dir, 'unreadable/gone.ts')}:5:3)`, `explode (${caller}:5:9)`),
      on(),
    );

    expect(a['code.file.path']).toBe(join(dir, 'unreadable/gone.ts'));
    expect(a[CONTEXT] as string).toContain(`${caller}:5:9`);
  });
});

describe('secrets in source lines', () => {
  test('literals on secret-named lines, key-like literals and webhook URLs are redacted', async () => {
    const path = write(
      'secrets/thrower.ts',
      [
        "const jwtSecret = process.env.JWT_SECRET ?? 'dev-only-fallback-value';",
        "const key = 'c2VjcmV0LWtleS1ieXRlcy1oZXJlLTEyMzQ=';",
        "const HMAC = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';",
        'const pw = "P@ssw0rd-not-for-prod";',
        "const hook = 'https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX';",
        "const db = 'postgres://app:s3cretpass@db.internal:5432/app';",
        "const opaque = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA';",
        'const config = { apiToken: `tok-${jwtSecret}-live` };',
        'void [jwtSecret, key, HMAC, pw, hook, db, opaque, config];',
        "export function explode(): never { throw new Error('exploded here'); }",
        '',
      ].join('\n'),
    );
    const a = await recordedFrom(path, { sourceContext: { root: dir, lines: 10 } });
    const context = a[CONTEXT] as string;

    expect(context).toContain("throw new Error('[redacted]')");

    for (const secret of [
      'dev-only-fallback-value',
      'c2VjcmV0LWtleS1ieXRlcy1oZXJlLTEyMzQ',
      '0123456789abcdef0123456789abcdef',
      'P@ssw0rd-not-for-prod',
      'XXXXXXXXXXXXXXXXXXXXXXXX',
      's3cretpass',
      'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA',
      'tok-',
    ])
      expect(context).not.toContain(secret);

    expect(context).toContain('const db ='); // the code is kept
  });
});

describe('every literal is redacted', () => {
  test('a fallback after `||`, a value on the line after its name, a comment', async () => {
    const path = write(
      'structural/thrower.ts',
      [
        "const jwtSecret = process.env.JWT_SECRET || 'super-secret-key';",
        'const apiKey =',
        "  'value-on-next-line';",
        '// rotated: token=abc123SECRETvalue',
        'void jwtSecret, apiKey;',
        "export function explode(): never { throw new Error('exploded here'); }",
        '',
      ].join('\n'),
    );
    const context = (await recordedFrom(path, { sourceContext: { root: dir, lines: 10 } }))[
      CONTEXT
    ] as string;

    for (const secret of ['super-secret-key', 'value-on-next-line', 'abc123SECRETvalue'])
      expect(context).not.toContain(secret);

    expect(context).toContain('const apiKey =');
  });

  test('literals at the edge of a cut window go whole', async () => {
    const pad = 'var f0=0;'.repeat(300);
    const line = [
      pad,
      "var db='postgres://admin:hunter2pass@db.internal:5432/app';",
      "var k='sk_live_abcdefghijklmnop1234';",
      'var x=1;'.repeat(9),
      "export function explode(){throw new Error('exploded here')}",
    ].join('');
    const path = write('structural/edge.ts', `${line}\n`);
    const context = (await recordedFrom(path, { sourceContext: { root: dir, lines: 0 } }))[
      CONTEXT
    ] as string;

    expect(context).toContain('throw new Error(');

    for (const piece of ['hunter2', 'pass@', 'sk_live', 'mnop1234', 'db.internal'])
      expect(context).not.toContain(piece);
  });
});

describe('template nesting and JSX', () => {
  test('a template nested in ${} across lines does not invert the rest of the file', async () => {
    const path = write(
      'nesting/thrower.ts',
      [
        'const items = [1, 2];',
        'const list = `<ul>${items',
        '  .map((i) => `<li>${i}</li>`)',
        "  .join('')}</ul>`;",
        "const after = 'secret-after-nesting';",
        'const later = `secret-in-later-template',
        'secret-on-its-second-line`;',
        'void list, after, later;',
        "export function explode(): never { throw new Error('exploded here'); }",
        '',
      ].join('\n'),
    );
    const context = (await recordedFrom(path, { sourceContext: { root: dir, lines: 10 } }))[
      CONTEXT
    ] as string;

    for (const secret of ['secret-after-nesting', 'secret-in-later', 'secret-on-its', '<li>'])
      expect(context).not.toContain(secret);

    expect(context).toContain('.map((i) =>');
  });

  test('JSX: the tag line and the lines after it are masked, the lines above shown', async () => {
    const path = write(
      'jsx/view.tsx',
      [
        'export function View() {',
        '  return <p><a href="x">t</a><b title="secret-attr">u</b><i data-k="secret-two"/></p>;',
        '}',
        '',
      ].join('\n'),
    );
    const a = await recorded(withStack('x', `View (${path}:2:3)`), on());
    const context = a[CONTEXT] as string;

    expect(context).not.toContain('secret-attr');
    expect(context).not.toContain('secret-two');
    expect(context).toContain('  1 | export function View() {');
    expect(context).toContain('> 2 |   [redacted]');
  });

  test('after a line too long to scan, lines are shown as [redacted]', async () => {
    const path = write(
      'doubt/bundle.js',
      [
        `var data = "${'x'.repeat(70_000)}";`,
        'var key = `opened ${1}',
        'still-inside-a-template`;',
        'function explode() { throw new Error("x"); }',
        '',
      ].join('\n'),
    );
    const a = await recorded(withStack('x', `explode (${path}:4:22)`), on());
    const context = a[CONTEXT] as string;

    expect(context).not.toContain('still-inside-a-template');
    expect(context).toContain('> 4 | [redacted]');
  });
});

describe('the scanner fails closed', () => {
  test('a `/` that may divide or start a regex: the line is masked', async () => {
    const path = write(
      'closed/ratio.tsx',
      [
        'export function Ratio({ done, total, v }: { done: number; total: number; v: string }) {',
        "  const pct = done! / total; const url = 'https://user:hunter2@internal.example/x';",
        '  return <Field value={v} /> ?? <Label text="secret-label" />;',
        '}',
        '',
      ].join('\n'),
    );
    const a = await recorded(withStack('x', `Ratio (${path}:3:3)`), on());
    const context = a[CONTEXT] as string;

    expect(context).not.toContain('hunter2');
    expect(context).not.toContain('internal.example');
    expect(context).not.toContain('secret-label');
    expect(context).toContain('  2 |   [redacted]');
    expect(context).toContain('> 3 |   [redacted]');
    expect(context).toContain('export function Ratio('); // line 1 is certain
  });

  test('a backtick inside a multi-line block comment does not desync the file', async () => {
    const path = write(
      'closed/comment.ts',
      [
        '/**',
        ' * Use it like `explode()`, or `',
        ' */',
        "const after = 'secret-after-comment';",
        'void after;',
        "export function explode(): never { throw new Error('exploded here'); }",
        '',
      ].join('\n'),
    );
    const context = (await recordedFrom(path, { sourceContext: { root: dir, lines: 10 } }))[
      CONTEXT
    ] as string;

    expect(context).not.toContain('secret-after-comment');
    expect(context).toContain("const after = '[redacted]';");
  });

  test('a file left unbalanced: lines after the last balanced point are masked', async () => {
    const path = write(
      'closed/open.ts',
      [
        "const fine = 'kept-out';",
        'function explode() { throw new Error("x"); }',
        'const open = `never closed',
        'secret-in-open-template',
        '',
      ].join('\n'),
    );
    const a = await recorded(withStack('x', `explode (${path}:2:22)`), {
      sourceContext: { root: dir, lines: 5 },
    });
    const context = a[CONTEXT] as string;

    expect(context).toContain('> 2 | function explode()');
    expect(context).not.toContain('secret-in-open-template');
    expect(context).toContain('  4 | [redacted]');
  });

  test('many columns on one long line: time and cache stay bounded', async () => {
    const { redactedCacheChars } = await import('../packages/telemetry/src/errors/source-lines');
    const line = Array.from({ length: 6000 }, (_, i) => `v${i}='s${i}';`).join('');
    const path = write('closed/wide.js', `${line}\n`);
    const before = redactedCacheChars();
    const started = performance.now();

    for (let column = 1; column < line.length; column += Math.floor(line.length / 150))
      await recorded(withStack('x', `f (${path}:1:${column})`), on());

    expect(performance.now() - started).toBeLessThan(5000);
    // One redacted copy of the line, whatever the column.
    expect(redactedCacheChars() - before).toBeLessThan(line.length);
  });
});

describe('secrets in source lines, quote parity', () => {
  /** The context of a module whose `explode()` throws on the last line of `lines`. */
  async function contextOf(name: string, lines: string[]): Promise<string> {
    const path = write(
      `parity/${name}.ts`,
      [...lines, "export function explode(): never { throw new Error('exploded here'); }", ''].join(
        '\n',
      ),
    );
    const a = await recordedFrom(path, { sourceContext: { root: dir, lines: 10 } });

    return a[CONTEXT] as string;
  }

  test('an apostrophe in a block comment does not invert the scan', async () => {
    const context = await contextOf('comment', [
      "const note = 1; /* it's */ const apiKey = 'hunter-two-value';",
      'void note, apiKey;',
    ]);

    expect(context).not.toContain('hunter-two-value');
  });

  test('a quote in a regex literal does not invert the scan', async () => {
    const context = await contextOf('regex', [
      "const re = /'/; const password = 'hunter-two-value';",
      'void re, password;',
    ]);

    expect(context).not.toContain('hunter-two-value');
  });

  test('an unpaired quote (JSX-like text): everything assigned on the line goes', async () => {
    const context = await contextOf('unpaired', [
      "const text = `<p>Don't</p>`; const token = 'hunter-two-value'; const b = \"it's\";",
      'void text, token, b;',
    ]);

    expect(context).not.toContain('hunter-two-value');
  });

  test('a secret named only in a string: the other literals on the line go', async () => {
    const context = await contextOf('named-in-string', [
      "const env: Record<string, string> = {}; const db = env['DB_PASSWORD'] ?? 'devpass-one';",
      'const config = { get: (_k: string, d: string) => d };',
      "const jwt = config.get('JWT_SECRET', 'dev-fallback-two');",
      'const creds = new Map<string, string>();',
      "creds.set('password', 'hunter-three');",
      'void db, jwt;',
    ]);

    expect(context).not.toContain('devpass-one');
    expect(context).not.toContain('dev-fallback-two');
    expect(context).not.toContain('hunter-three');
    expect(context).toContain('env['); // the code around literals stays
  });

  test('a multi-line template literal opened on a secret-named line', async () => {
    const context = await contextOf('template', [
      'const serviceAccountKey = `{',
      '  "type": "service_account",',
      '  "client_email": "ops@example.com",',
      '  "private_key_id": "c2VydmljZS1hY2NvdW50LWtleS1pZC0xMjM0NTY=",',
      '}`;',
      'const greeting = `hello',
      '  aGVsbG8tdGhpcy1pcy1hLWtleS1ydW4tMTIzNDU2Nzg=',
      'world`;',
      'void serviceAccountKey, greeting;',
    ]);

    expect(context).not.toContain('ops@example.com');
    expect(context).not.toContain('c2VydmljZS1hY2NvdW50');
    expect(context).not.toContain('aGVsbG8tdGhpcy1pcy1h'); // a key-like run, any template
    expect(context).toContain('void serviceAccountKey, greeting;');
  });

  test('a string mentioning a private key header does not blank the window', async () => {
    const context = await contextOf('pem-mention', [
      "const isPem = (s: string) => s.startsWith('-----BEGIN PRIVATE KEY-----');",
      "const label = 'still-visible';",
      'void isPem, label;',
    ]);

    expect(context).toContain('const label =');
    expect(context).toContain('void isPem, label;');
  });

  test('the code around literals is shown: members, calls, keys', async () => {
    const context = await contextOf('not-secret', [
      "class C { private readonly name = 'kept-value'; }",
      "const o = {}; if (Object.keys(o).length < 0) throw new Error('empty input');",
      'void C;',
    ]);

    expect(context).toContain('private readonly name =');
    expect(context).toContain('Object.keys(o).length');
  });

  test('a long minified line: the window shows the throw, secrets before it and in it go', async () => {
    const filler = (n: number): string =>
      Array.from({ length: n }, (_, i) => `var f${i}=${i};`).join('');
    const line = [
      filler(700),
      'var jwtSecret="dev-fallback-hunter";',
      filler(300),
      'var pw="hunter-in-window";',
      "export function explode(){throw new Error('exploded here')}",
    ].join('');
    const path = write('parity/minified.ts', `${line}\n`);
    const a = await recordedFrom(path, { sourceContext: { root: dir, lines: 0 } });
    const context = a[CONTEXT] as string;

    expect(line.indexOf('throw')).toBeGreaterThan(9000);
    expect(context).toContain('throw new Error(');
    expect(context).not.toContain('dev-fallback-hunter');
    expect(context).not.toContain('hunter-in-window');
  });

  test('a window starting inside a secret value named before it', async () => {
    const value = `tail-of-a-long-secret-value-${'q'.repeat(400)}`;
    const line = [
      'var f0=0;'.repeat(200),
      `var appSecret="${value}";`,
      "export function explode(){throw new Error('exploded here')}",
    ].join('');
    const path = write('parity/mid-value.ts', `${line}\n`);
    const a = await recordedFrom(path, { sourceContext: { root: dir, lines: 0 } });
    const context = a[CONTEXT] as string;

    expect(context).toContain('throw new Error(');
    expect(context).not.toContain('qqqqqqqqqq');
    expect(context).toContain('throw new Error(');
    expect(context).not.toContain('dev-fallback-hunter');
    expect(context).not.toContain('hunter-in-window');
  });
});

describe('source context cost', () => {
  test('three 2.5 MB minified lines: < 100 ms the first time, < 20 ms after', async () => {
    const { sourceContextOf } = await import('../packages/telemetry/src/errors/source-context');
    const big = (seed: number): string =>
      Array.from({ length: 250_000 }, (_, i) => `v${seed}_${i}=1;`)
        .join('')
        .slice(0, 2_500_000);
    const path = write('perf/bundle.js', [big(1), big(2), big(3)].join('\n'));
    const stack = `Error: x\n    at f (${path}:2:1250000)`;
    const options = { lines: 3, frames: 3, root: dir };

    let started = performance.now();
    const first = sourceContextOf(stack, 'Error: x', options);
    const firstMs = performance.now() - started;

    started = performance.now();

    for (let i = 0; i < 5; i++) sourceContextOf(stack, 'Error: x', options);

    const laterMs = (performance.now() - started) / 5;

    expect(first?.text).toContain('> 2 |');
    expect(firstMs).toBeLessThan(100);
    expect(laterMs).toBeLessThan(20);
  });
});

describe('frames are read after the header', () => {
  test("a message getter that differs from the stack's header", async () => {
    const path = write(
      'getter/thrower.ts',
      [
        'export function explode(): never {',
        "  const e = new Error('original');",
        "  Object.defineProperty(e, 'message', { get: () => 'from a getter' });",
        '  throw e;',
        '}',
        '',
      ].join('\n'),
    );
    const a = await recordedFrom(path);

    expect(a['exception.message']).toBe('from a getter');
    expect(a['code.file.path']).toBe(path);
  });

  test('a message changed after the stack was read', async () => {
    const path = write(
      'changed/thrower.ts',
      [
        'export function explode(): never {',
        "  const e = new Error('line one\\nline two');",
        '  void e.stack;',
        "  e.message = 'changed';",
        '  throw e;',
        '}',
        '',
      ].join('\n'),
    );
    const a = await recordedFrom(path);

    expect(a['code.file.path']).toBe(path);
    expect(a['code.line.number']).toBe(2);
  });
});

describe('source context reads only app code', () => {
  test('`at` lines inside the message are not frames', async () => {
    const secret = write('msg/secret.ts', 'export const password = 1;\n');
    const error = new Error(`bad input\n    at evil (${secret}:1:1)`);
    const a = await recorded(error, on());

    expect(String(a[CONTEXT])).not.toContain('secret.ts');
    expect(a['code.file.path']).not.toBe(secret);
  });

  test('files outside the root are not read', async () => {
    const a = await recorded(withStack('x', 'f (/etc/passwd:1:1)', 'g (/etc/hosts.ts:1:1)'), on());

    expect(a[CONTEXT]).toBeUndefined();
    expect(a['code.file.path']).toBeUndefined();
  });

  test('dotfiles, dot directories and non-code files under the root are not read', async () => {
    const env = write('dots/.env', 'SECRET=hunter2hunter2\n');
    const hidden = write('dots/.git/hooks/x.ts', 'export const hunter2hunter2 = 1;\n');
    const json = write('dots/config.json', '{"hunter2hunter2": 1}\n');
    const a = await recorded(
      withStack('x', `a (${env}:1:1)`, `b (${hidden}:1:1)`, `c (${json}:1:1)`),
      { sourceContext: { root: dir, frames: 3 } },
    );

    expect(String(a[CONTEXT])).not.toContain('hunter2hunter2');
  });

  test('a symlink under the root pointing outside it is not followed', async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'bunavel-outside-')));
    const target = join(outside, 'leak.ts');

    writeFileSync(target, 'export const leaked = "hunter2hunter2";\n');
    const link = join(dir, 'link.ts');

    await Bun.$`ln -s ${target} ${link}`.quiet();
    const a = await recorded(withStack('x', `f (${link}:1:1)`), on());

    expect(String(a[CONTEXT])).not.toContain('hunter2hunter2');
    rmSync(outside, { recursive: true, force: true });
  });
});
