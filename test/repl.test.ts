// repl() driven with piped input: the helpers, top-level await, promises printed once they
// settle, multi-line input, errors, commands, and the app closing (shutdown hooks run).
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { Injectable, Module } from 'bunavel';
import {
  AppModule,
  GREETING,
  RequestCounter,
  UsersModule,
  UsersService,
} from './fixtures/repl-app';
import { drive, session } from './fixtures/repl-harness';

const context = { UsersService, RequestCounter, UsersModule, GREETING };
const run = (lines: string[]) => session(AppModule, lines, { context, logger: false });
let logs: string[] = [];
const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
  logs.push(args.join(' '));
});

afterEach(() => {
  logs = [];
});

describe('helpers', () => {
  test('get() resolves a provider whose methods can be called', async () => {
    const out = await run(['const users = get(UsersService)', "users.hello('Grace')"]);

    expect(out).toContain('"Hello, Grace"');
    // A declaration prints nothing.
    expect(out).not.toContain('UsersService {');
  });

  test('resolve() builds a request-scoped provider, fresh each call', async () => {
    const out = await run(['resolve(RequestCounter).bump()', 'resolve(RequestCounter).bump()']);

    expect(out.match(/^(?:bunavel> )?1$/gm)).toHaveLength(2);
  });

  test('select() looks from inside one module', async () => {
    const out = await run(['select(UsersModule).get(GREETING, { strict: true })']);

    expect(out).toContain('"Hello"');
  });

  test('modules() lists every module with its providers, imports and exports', async () => {
    const out = await run([
      'const list = modules()',
      'JSON.stringify(list.find((m) => m.name === "AppModule"))',
      'JSON.stringify(list.find((m) => m.name === "UsersModule").exports)',
    ]);

    expect(out).toContain(
      JSON.stringify(
        JSON.stringify({
          name: 'AppModule',
          global: false,
          imports: ['UsersModule'],
          providers: ['RequestCounter', 'ShutdownProbe'],
          controllers: [],
          exports: [],
        }),
      ),
    );
    expect(out).toContain(JSON.stringify(JSON.stringify(['UsersService'])));
  });

  test("modules() hides the framework's own module unless asked for internal ones", async () => {
    const out = await run([
      'JSON.stringify(modules().map((m) => m.name))',
      'const all = modules({ internal: true })',
      'JSON.stringify(all.map((m) => m.name))',
      'all[0].providers.includes("InjectionToken(SHUTDOWN_CONTROLLER)")',
    ]);

    expect(out).toContain(JSON.stringify(JSON.stringify(['UsersModule', 'AppModule'])));
    expect(out).toContain(
      JSON.stringify(JSON.stringify(['BunavelCoreModule', 'UsersModule', 'AppModule'])),
    );
    expect(out).toContain('true');
  });

  test('methods() lists what an instance or a class can be called with', async () => {
    const out = await run([
      'methods(get(UsersService)).join()',
      'methods(UsersService).join()',
      'methods(1)',
    ]);

    expect(out.match(/"hello,findAll"/g)).toHaveLength(2);
    expect(out).toContain('TypeError: methods(): pass an instance or a class (got 1)');
  });

  test("the app's classes are globals by name, without the context option", async () => {
    const out = await session(
      AppModule,
      [
        'get(UsersService).hello("Ada")',
        'resolve(RequestCounter).bump()',
        'typeof ShutdownProbe',
        'select(UsersModule) instanceof Object',
      ],
      { logger: false },
    );

    expect(out).toContain('"Hello, Ada"');
    expect(out).toContain('"function"');
    expect(out).toContain('true');
    expect(out).not.toContain('Uncaught');
    expect('UsersService' in globalThis).toBe(false);
  });

  test('app is the context, and help() prints the helpers', async () => {
    const out = await run(['app.get(UsersService) === get(UsersService)', 'help()']);

    expect(out).toContain('true');
    expect(out).toContain('select(Module)');
    expect(out).toContain('.exit');
  });
});

describe('evaluation', () => {
  test('top-level await, and a promise result printed once it settles', async () => {
    const out = await run([
      'const all = await get(UsersService).findAll()',
      'all.length',
      'get(UsersService).findAll()',
    ]);

    expect(out).toContain('name: "Ada"');
    expect(out).not.toContain('Promise');
  });

  test('lines run in order, each after the one before settles', async () => {
    const out = await run(['await Bun.sleep(20); "first"', '"second"']);

    expect(out.indexOf('"first"')).toBeLessThan(out.indexOf('"second"'));
  });

  test('declarations last for the session; TypeScript is stripped', async () => {
    const out = await run([
      'const n: number = 20',
      'class Box { constructor(readonly v: number) {} }',
      'function twice(x: number) { return x * 2 }',
      'twice(new Box(n).v) + 2',
    ]);

    expect(out).toContain('42');
  });

  test('unfinished input waits for more lines; .break drops it', async () => {
    const out = await run(['Math.max(', '  1,', '  7)', '[1,', '.break', '"after"']);

    expect(out).toContain('7');
    expect(out).toContain('"after"');
    expect(out).not.toContain('Uncaught');
  });

  test('errors are printed with _error set, and the session goes on', async () => {
    const out = await run([
      "throw new Error('boom')",
      '_error.message',
      'await Promise.reject(new Error("later"))',
      'a b',
      '1 + 1',
    ]);

    expect(out).toContain('Uncaught Error: boom');
    expect(out).toContain('"boom"');
    expect(out).toContain('Uncaught Error: later');
    expect(out).toContain('Uncaught SyntaxError: Expected ";" but found "b"');
    expect(out).toContain('2');
    // The REPL's own frames are left out of the trace.
    expect(out).not.toContain('repl-session.ts');
  });

  test('a declaration prints nothing; a declaration then an expression prints the expression', async () => {
    const out = await run(['const quiet = 40', 'const loud = 41; loud + 1']);

    expect(out).not.toContain('40');
    expect(out).toContain('42');
  });

  test('_ is the last result', async () => {
    expect(await run(['21', '_ * 2'])).toContain('42');
  });

  test('import statements and import() work', async () => {
    const out = await run([
      "import { join } from 'node:path'",
      "join('a', 'b')",
      "(await import('node:path')).basename('/x/y.ts')",
    ]);

    expect(out).toContain('"a/b"');
    expect(out).toContain('"y.ts"');
  });

  test('an unknown command is reported; .help prints the help', async () => {
    const out = await run(['.nope', '.help']);

    expect(out).toContain('Unknown command .nope');
    expect(out).toContain('Helpers:');
  });
});

describe('ending', () => {
  test('.exit closes the app: onApplicationShutdown runs and lines after it are skipped', async () => {
    const out = await run(['.exit', '"never"']);

    expect(out).not.toContain('never');
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('the end of input closes the app too', async () => {
    await run(['1']);
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('the helpers are removed from the global scope afterwards', async () => {
    await run(['1']);

    for (const name of ['get', 'resolve', 'select', 'modules', 'methods', 'help', 'app', '_'])
      expect(name in globalThis).toBe(false);
  });

  test('close() via SIGTERM stops waiting for an evaluation still running', async () => {
    const d = drive(AppModule, { context, logger: false });

    d.input.write('await new Promise(() => {})\n');
    await Bun.sleep(20);
    process.emit('SIGTERM', 'SIGTERM');
    await d.done;
    expect(d.text()).toContain('Interrupted');
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('a signal drops the lines not run yet and closes the app once', async () => {
    const d = drive(AppModule, { context, logger: false });

    d.input.write('await new Promise(() => {})\nawait new Promise(() => {})\n"never run"\n');
    await Bun.sleep(20);
    process.emit('SIGINT', 'SIGINT');
    await d.done;
    expect(d.text()).not.toContain('never run');
    expect(logs.filter((l) => l.startsWith('onApplicationShutdown'))).toHaveLength(1);
  });

  test('the end of piped input runs what was read and waits for it to settle', async () => {
    const out = await run(['await Bun.sleep(30); "settled"', '"after"']);

    expect(out).toContain('"settled"');
    expect(out).toContain('"after"');
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('a process waiting at the end of input stays up, and a signal still shuts it down', async () => {
    // Without the session holding the process open, Bun exits 13 (an unsettled top-level
    // await) once input ends, and the app never closes.
    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, 'fixtures', 'repl-script.ts')],
      {
        stdin: new TextEncoder().encode('await new Promise(() => {})\n'),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );

    await Bun.sleep(500);
    expect(proc.exitCode).toBeNull();
    proc.kill('SIGTERM');
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);

    expect(code).toBe(0);
    expect(out).toContain('Interrupted');
    expect(out).toContain('onApplicationShutdown ran (close)');
    expect(out).toContain('repl() resolved');
  });

  test('a boot failure rejects and leaves no helpers behind', async () => {
    @Injectable()
    class Broken {
      onModuleInit() {
        throw new Error('no database');
      }
    }

    @Module({ providers: [Broken] })
    class BrokenModule {}

    await expect(session(BrokenModule, ['1'], { logger: false })).rejects.toThrow('no database');
    expect('get' in globalThis).toBe(false);
  });
});

test('the banner names the root module', async () => {
  expect(await run([])).toContain('AppModule is running. Type help()');
  spy.mockRestore();
});
