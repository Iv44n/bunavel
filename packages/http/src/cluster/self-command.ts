/** `--inspect`, `--inspect-wait`, `--inspect-brk`, bare or `=value`. */
const INSPECT = /^--inspect(?:-wait|-brk)?(?:=.*)?$/;
/** `--watch` and `--hot` re-run the supervisor in place, which can't track its old workers. */
const RELOAD = /^--(?:watch|hot)$/;

function tokens(options: string | undefined): string[] {
  return options?.trim() ? options.trim().split(/\s+/) : [];
}

/** Whether Bun runs this process under `--watch` or `--hot` (as flags or in $BUN_OPTIONS). */
export function reloading(
  execArgv: readonly string[] = process.execArgv,
  bunOptions: string | undefined = process.env.BUN_OPTIONS,
): boolean {
  return [...execArgv, ...tokens(bunOptions)].some((flag) => RELOAD.test(flag));
}

/** $BUN_OPTIONS for a worker: the supervisor's, minus debugger flags. */
export function workerBunOptions(
  bunOptions: string | undefined = process.env.BUN_OPTIONS,
): string | undefined {
  if (bunOptions === undefined) return undefined;

  return tokens(bunOptions)
    .filter((t) => !INSPECT.test(t))
    .join(' ');
}

/**
 * The command that starts this program again, arguments included: the executable alone when it
 * was built with `bun build --compile` (argv[1] is then the embedded `/$bunfs/...` entry, not a
 * file), else Bun, its own flags (`--smol`, `--preload x`...) and the entry script, which is the
 * source file under `bun main.ts` and the bundle under `bun dist/main.js`.
 *
 * Debugger flags are dropped: every worker would bind the same inspector port. Flags that came
 * from $BUN_OPTIONS (Bun lists them first in execArgv) are dropped too, since the worker inherits
 * the variable and would otherwise get them twice.
 */
export function selfCommand(
  standalone: boolean = Bun.isStandaloneExecutable,
  argv: readonly string[] = process.argv,
  execPath: string = process.execPath,
  execArgv: readonly string[] = process.execArgv,
  bunOptions: string | undefined = process.env.BUN_OPTIONS,
): string[] {
  const args = argv.slice(2);

  if (standalone) return [execPath, ...args];

  const entry = argv[1];

  if (!entry) throw new Error('Bunavel.cluster(): process.argv has no entry script to start again');

  const inherited = tokens(bunOptions);
  const fromOptions = inherited.every((t, i) => execArgv[i] === t) ? inherited.length : 0;
  const flags = execArgv.slice(fromOptions).filter((flag) => !INSPECT.test(flag));

  return [execPath, ...flags, entry, ...args];
}
