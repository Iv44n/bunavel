import vm from 'node:vm';
import { isThenable } from '@bunavel/core/internal';
import { REPL_FILENAME } from './repl.constants';
import { isIncompleteInput } from './utils/is-incomplete-input';
import { transpileMessages } from './utils/transpile-messages';

/** compile()'s answer for input that needs another line. */
export const INCOMPLETE = Symbol('incomplete');

/**
 * Turns REPL input into code and runs it in the process's own global scope, so the app's
 * classes, `instanceof` and `import()` work as they do in the app.
 *
 * Bun.Transpiler's `replMode` (the transform behind `bun repl`) does the REPL part: TypeScript
 * is stripped, top-level declarations become `var`s that last across inputs, the input is
 * wrapped in an async function when it awaits, and the last expression comes back as
 * `{ value }`. It is documented only in bun-types (TranspilerOptions.replMode, "REPL mode
 * transforms"); its output shape is probed, not documented: tests cover it.
 */
export class ReplEvaluator {
  private readonly transpiler = new Bun.Transpiler({ loader: 'ts', replMode: true });
  /** Set once the session is over: an evaluation still running then leaves `_` alone. */
  private disposed = false;

  /** Stops evaluations still running from writing `_` / `_error` (the globals are restored). */
  dispose(): void {
    this.disposed = true;
  }

  /** Code to run, INCOMPLETE when the input goes on, or a SyntaxError thrown. */
  compile(source: string): string | typeof INCOMPLETE {
    try {
      return this.transpiler.transformSync(source);
    } catch (error) {
      if (isIncompleteInput(source, error)) return INCOMPLETE;

      throw new SyntaxError(transpileMessages(error).join('; '), { cause: error });
    }
  }

  /**
   * Runs compiled code and settles its value: undefined for a statement, else the last
   * expression's value, awaited when it is a promise. The result becomes `_`, a thrown error
   * `_error`.
   */
  async evaluate(code: string): Promise<unknown> {
    const scope = globalThis as Record<string, unknown>;

    try {
      // USE_MAIN_CONTEXT_DEFAULT_LOADER: without it import() (and `import x from`) throws "A
      // dynamic import callback was not specified" in Bun. Probed: Bun's docs don't cover it.
      const ran: unknown = vm.runInThisContext(code, {
        filename: REPL_FILENAME,
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      });
      const settled = isThenable(ran) ? await ran : ran;
      let value = valueOf(settled);

      if (isThenable(value)) value = await value;

      if (value !== undefined && !this.disposed) scope._ = value;

      return value;
    } catch (error) {
      if (!this.disposed) scope._error = error;

      throw error;
    }
  }
}

/** The value replMode wraps as `{ __proto__: null, value }`, or undefined for a statement. */
function valueOf(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return undefined;

  if (Object.getPrototypeOf(result) !== null || !Object.hasOwn(result, 'value')) return undefined;

  return (result as { value: unknown }).value;
}
