import { writeSync } from 'node:fs';
import { commandWords, findHeader, HEADERS, loadCommand } from './commands/command.registry';
import { cliVersion, setFrameworkVersion } from './utils/version';
import { UsageError } from './help/errors';
import { formatCommandHelp, formatRootHelp, ROOT_OPTIONS } from './help/help.formatter';
import { didYouMean } from './help/suggest';
import { parseCommandArgs } from './utils/args';
import { CliError, log, setSink } from './utils/logger';

export { parseCommandArgs };

/** `bunavel --help`. */
export const rootHelp = () => formatRootHelp([...HEADERS], cliVersion());

export interface MainOptions {
  /** The `bunavel` package's version, passed by its bin (written into new projects). */
  bunavelVersion?: string;
}

function printError(error: CliError): number {
  log.error(error.message);

  if (error instanceof UsageError && error.hint) log.hint(error.hint);

  return 1;
}

/** An unknown first word: a command (or root option) with a suggestion and a hint. */
function unknownCommand(name: string): UsageError {
  const hint = 'Run "bunavel --help" for the list of commands.';

  if (name.startsWith('-')) {
    const flags = Object.keys(ROOT_OPTIONS).map((o) => `--${o}`);

    return new UsageError(`Unknown option ${name}.${didYouMean(name, flags)}`, hint);
  }

  return new UsageError(`Unknown command "${name}".${didYouMean(name, commandWords())}`, hint);
}

/** Runs the CLI and resolves with the exit code. `argv` excludes `bun` and the script. */
export async function main(
  argv: string[],
  cwd = process.cwd(),
  options: MainOptions = {},
): Promise<number> {
  setFrameworkVersion(options.bunavelVersion);
  const [name, ...rest] = argv;

  if (!name || name === '--help' || name === '-h') {
    log.info(rootHelp());

    return 0;
  }

  if (name === '--version' || name === '-v') {
    log.info(cliVersion());

    return 0;
  }

  const header = findHeader(name);

  if (!header) return printError(unknownCommand(name));

  try {
    const command = await loadCommand(header);

    // The words to complete are taken as typed, flags and `--` included.
    if (header.name === '__complete')
      return await command.run({ positionals: rest, values: {}, passthrough: [], cwd });

    const input = parseCommandArgs(command, rest, cwd);

    if (input.values.help) {
      log.info(formatCommandHelp(command));

      return 0;
    }

    return await command.run(input);
  } catch (error) {
    if (error instanceof CliError) return printError(error);

    throw error;
  }
}

/**
 * Writes all of `text` to a file descriptor before returning: a pipe takes 64 KiB at a time, so
 * `process.stdout.write` followed by `process.exit` can drop the rest. Partial writes go on from
 * where they stopped; a full non-blocking pipe (EAGAIN) is retried after a millisecond, and a
 * closed one (EPIPE) ends the write quietly.
 */
export function writeAllSync(fd: number, text: string): void {
  const bytes = Buffer.from(text);
  let offset = 0;

  while (offset < bytes.length) {
    try {
      offset += writeSync(fd, bytes, offset);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;

      if (code === 'EPIPE') return; // the reader left (`| head -1`): nothing more to say

      if (code !== 'EAGAIN') throw error;

      Bun.sleepSync(1);
    }
  }
}

/**
 * What the bins run: `main`, then the exit code. `__complete` writes its output synchronously
 * and exits, so a project config with an open handle (a timer, a client) can't keep the shell
 * waiting on Tab, and a long candidate list isn't cut short by the exit.
 */
export async function runBin(argv: string[], options: MainOptions = {}): Promise<void> {
  if (argv[0] !== '__complete') {
    process.exitCode = await main(argv, process.cwd(), options);

    return;
  }

  let out = '';
  const restore = setSink({ out: (text) => (out += text + '\n'), err: () => {}, color: false });
  let code: number;

  try {
    code = await main(argv, process.cwd(), options);
  } finally {
    restore();
  }

  writeAllSync(1, out);
  process.exit(code);
}
