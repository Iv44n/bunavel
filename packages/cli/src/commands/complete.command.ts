import { complete } from '../completion/complete';
import { Directive, formatCompletion } from '../completion/completion.protocol';
import type { Command } from '../interfaces/command.interface';
import { log, setSink } from '../utils/logger';
import { COMMAND_HEADERS } from './command.registry';

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const;

/**
 * Runs `fn` with all output dropped: the CLI's own logger, `console.*`, and direct writes to
 * stdout and stderr. A project config that prints when it loads would otherwise add lines to the
 * protocol's output, which the shell would offer as candidates.
 */
async function silenced<T>(fn: () => Promise<T>): Promise<T> {
  const restoreSink = setSink({ out: () => {}, err: () => {}, color: false });
  const saved = CONSOLE_METHODS.map((m) => [m, console[m]] as const);
  const { stdout, stderr } = process;
  const writes = [stdout.write, stderr.write] as const;
  const swallow = ((...args: unknown[]) => {
    const callback = args.findLast((a) => typeof a === 'function') as (() => void) | undefined;

    callback?.();

    return true;
  }) as typeof stdout.write;

  for (const m of CONSOLE_METHODS) console[m] = () => {};

  stdout.write = swallow;
  stderr.write = swallow;

  try {
    return await fn();
  } finally {
    for (const [m, original] of saved) console[m] = original;

    [stdout.write, stderr.write] = writes;
    restoreSink();
  }
}

/**
 * `bunavel __complete <words...>`: what the shell scripts call on every Tab. Everything after
 * `__complete` is a word typed on the command line, flags included, so this command bypasses
 * option parsing (see `main`). Nothing but the protocol reaches stdout; a failure (or a config
 * that takes too long to load) is reported with the Error directive.
 */
export const completeCommand: Command = {
  ...COMMAND_HEADERS.__complete,
  arguments: [{ name: 'words', variadic: true, description: 'The words typed after bunavel' }],
  options: {},
  async run({ positionals, cwd }) {
    let output: string;

    try {
      output = formatCompletion(await silenced(() => complete(positionals, cwd)));
    } catch {
      output = formatCompletion({ candidates: [], directive: Directive.Error });
    }

    log.info(output);

    return 0;
  },
};
