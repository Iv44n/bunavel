import { resolve } from 'node:path';
import type { ModuleImport } from '@bunavel/core';
import { isDynamicModule } from '@bunavel/core/internal';
import { Bunavel } from '../bunavel';
import type { ReplOptions } from './interfaces/repl-options.interface';
import { ReplEvaluator } from './repl-evaluator';
import { ReplGlobals } from './repl-globals';
import { ReplHistory } from './repl-history';
import { ReplSession } from './repl-session';
import { HELPER_NAMES, HISTORY_FILE, HISTORY_SIZE, PROMPT } from './repl.constants';
import { classGlobals } from './utils/class-globals';
import { createHelpers } from './utils/create-helpers';

const isTTY = (stream: object): boolean => 'isTTY' in stream && stream.isTTY === true;

/**
 * Boots the app without a server (as `Bunavel.createApplicationContext()` does) and opens an
 * interactive REPL on it, with helpers in the global scope: `get(UsersService)`, `resolve()`,
 * `select(Module)`, `modules()`, `methods(x)`, `help()` and `app`. The app's module, provider
 * and controller classes are globals too, by name. Top-level await works, and a result that is
 * a promise is printed once it settles.
 *
 *   // src/repl.ts, run with `bunavel repl` (or `bun src/repl.ts`)
 *   import { repl } from 'bunavel/repl';
 *   import { AppModule } from './app.module';
 *
 *   await repl(AppModule);
 *
 * Resolves once the session ends (`.exit`, Ctrl+D, Ctrl+C twice, or SIGINT/SIGTERM without a
 * terminal) and the app has closed: shutdown hooks such as onApplicationShutdown have run.
 */
export async function repl(root: ModuleImport, options: ReplOptions = {}): Promise<void> {
  const module = await root;
  const app = await Bunavel.createApplicationContext(module, {
    logger: options.logger,
    abortOnError: options.abortOnError,
  });
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const terminal = options.terminal ?? (isTTY(input) && isTTY(output));
  const historySize = options.historySize ?? HISTORY_SIZE;
  const globals = new ReplGlobals();
  const evaluator = new ReplEvaluator();
  let session: ReplSession | undefined;
  const onSignal = () => session?.close();

  try {
    const history =
      options.historyFile === false || historySize <= 0
        ? undefined
        : await ReplHistory.load(resolve(options.historyFile ?? HISTORY_FILE), historySize);

    session = new ReplSession({
      input,
      output,
      terminal,
      colors: options.colors ?? (terminal && !process.env.NO_COLOR),
      prompt: options.prompt ?? PROMPT,
      evaluator,
      history,
    });
    const write = (text: string) => session?.write(text);

    globals.install({
      ...classGlobals(app.select(module).moduleRef.container.modules),
      ...Object.fromEntries(HELPER_NAMES.map((name) => [name, undefined])),
      ...createHelpers(app, module, write),
      ...options.context,
    });
    // In a terminal Ctrl+C reaches readline as a key; these are signals from outside.
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    write(
      `${isDynamicModule(module) ? module.module.name : module.name} is running. ` +
        'Type help() for the helpers, .exit to close it.',
    );
    await session.run();
    await history?.flush();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    // First: an evaluation the session stopped waiting for must not set _ once it's restored.
    evaluator.dispose();
    globals.restore();
    await app.close();
  }
}
