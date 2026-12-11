import type { Command, CommandOptions } from '../interfaces/command.interface';
import { CliError } from '../utils/logger';
import { usageLine } from './help.formatter';
import { didYouMean } from './suggest';

/** A mistake in how the CLI was called: printed with a short hint below it, exit code 1. */
export class UsageError extends CliError {
  override name = 'UsageError';
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

/** The two lines under a usage error: the usage line and where to find more. */
export function usageHint(command: Command): string {
  return `Usage: ${usageLine(command)}\nRun "bunavel ${command.name} --help" for all options.`;
}

/** `--name` for every visible option, plus `--no-name` for negatable ones and `--help`. */
export function optionFlags(options: CommandOptions): string[] {
  const flags = ['--help'];

  for (const [name, spec] of Object.entries(options)) {
    if (spec.hidden) continue;

    flags.push(`--${name}`);

    if (spec.negatable) flags.push(`--no-${name}`);
  }

  return flags;
}

interface ParseArgsError extends Error {
  code?: string;
}

/**
 * Turns a strict `parseArgs` error into a message with a suggestion. `args` is what the user
 * typed: an unknown short option that came from a single-dash word (`-watch`) is matched as
 * `--watch`.
 */
export function parseErrorMessage(error: ParseArgsError, command: Command, args: string[]): string {
  const message = error.message;

  if (error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    let flag = /Unknown option '([^']+)'/.exec(message)?.[1];

    if (!flag) return message;

    // Inside a group of short flags (`-watc`), Bun names the bad letter without its dash.
    if (/^[^-]$/.test(flag)) flag = `-${flag}`;

    const flags = optionFlags(command.options);

    if (/^-[^-]$/.test(flag)) {
      const word = args.find((a) => /^-[a-zA-Z][\w-]+$/.test(a) && a.includes(flag.slice(1)));

      if (word) return `Unknown option ${word}.${didYouMean(`-${word}`, flags)}`;

      return `Unknown option ${flag}.`;
    }

    return `Unknown option ${flag}.${didYouMean(flag.replace(/=.*$/, ''), flags)}`;
  }

  if (error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    const flag = /Option '(?:-\w, )?(--[\w-]+)/.exec(message)?.[1];

    if (flag && message.includes('argument missing')) {
      const spec = command.options[flag.slice(2)];

      return `Option ${flag} needs a value: ${flag} <${spec?.valueName ?? 'value'}>.`;
    }

    if (flag && message.includes('does not take an argument'))
      return `Option ${flag} doesn't take a value.`;
  }

  return message;
}

/**
 * Checks every option with `choices`: `--sourcemap must be one of none, linked, external,
 * inline (got "extrnal"). Did you mean "external"?`
 */
export function checkChoices(command: Command, values: Record<string, unknown>): void {
  for (const [name, spec] of Object.entries(command.options)) {
    const raw = values[name];

    if (!spec.choices || raw === undefined) continue;

    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (typeof value !== 'string' || spec.choices.includes(value)) continue;

      throw new UsageError(
        `--${name} must be one of ${spec.choices.join(', ')} (got "${value}").` +
          didYouMean(value, spec.choices),
        usageHint(command),
      );
    }
  }
}
