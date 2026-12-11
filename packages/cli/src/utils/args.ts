import { parseArgs, type ParseArgsConfig } from 'node:util';
import { checkChoices, parseErrorMessage, usageHint, UsageError } from '../help/errors';
import { HELP_OPTION } from '../help/help.formatter';
import type { Command, CommandInput, CommandOptions } from '../interfaces/command.interface';

/** The short flag → long name map of a command, `-h` included. */
export function shortFlags(options: CommandOptions): Map<string, string> {
  const shorts = new Map<string, string>([['h', 'help']]);

  for (const [name, o] of Object.entries(options)) if (o.short) shorts.set(o.short, name);

  return shorts;
}

/** Only what `parseArgs` understands: help-only fields such as `default` must not reach it. */
function parseArgsOptions(options: CommandOptions): NonNullable<ParseArgsConfig['options']> {
  const out: NonNullable<ParseArgsConfig['options']> = {};

  for (const [name, { type, short, multiple }] of Object.entries({
    ...options,
    help: HELP_OPTION,
  })) {
    out[name] = { type, ...(short ? { short } : {}), ...(multiple ? { multiple } : {}) };
  }

  return out;
}

/** `-wd` → `-w -d`, when every letter is a known short flag. */
export function splitShortFlags(args: string[], shorts: Map<string, string>): string[] {
  return args.flatMap((arg) =>
    /^-[a-zA-Z]{2,}$/.test(arg) &&
    arg
      .slice(1)
      .split('')
      .every((ch) => shorts.has(ch))
      ? arg
          .slice(1)
          .split('')
          .map((ch) => `-${ch}`)
      : [arg],
  );
}

/**
 * Prepares argv for parseArgs: combined short flags are split (`-wd` → `-w -d`, when every letter
 * is a known short flag), and optional-value flags get their value attached: `--debug 9229` →
 * `--debug=9229`, a bare `--debug` → `--debug=` (its default).
 */
export function normalizeArgs(args: string[], command: Command): string[] {
  const bare = command.bareValues ?? {};
  const shorts = shortFlags(command.options);
  const split = splitShortFlags(args, shorts);
  const out: string[] = [];

  for (let i = 0; i < split.length; i++) {
    const arg = split[i]!;
    const name = arg.startsWith('--') ? arg.slice(2) : shorts.get(arg.slice(1));
    const spec = name !== undefined && !arg.includes('=') ? bare[name] : undefined;

    if (!spec) {
      out.push(arg);
      continue;
    }

    const next = split[i + 1];

    if (next !== undefined && spec.next?.test(next)) {
      out.push(`--${name}=${next}`);
      i++;
    } else {
      out.push(`--${name}=${spec.value}`);
    }
  }

  return out;
}

/**
 * Parses argv for a command: strict, so an unknown option or a missing value is a `UsageError`
 * with a suggestion; values outside an option's `choices` are refused too.
 */
export function parseCommandArgs(command: Command, args: string[], cwd: string): CommandInput {
  const dashdash = args.indexOf('--');
  const own = dashdash < 0 ? args : args.slice(0, dashdash);
  const passthrough = dashdash < 0 ? [] : args.slice(dashdash + 1);
  let parsed: { values: Record<string, unknown>; positionals: string[] };

  try {
    parsed = parseArgs({
      args: normalizeArgs(own, command),
      options: parseArgsOptions(command.options),
      allowPositionals: true,
      allowNegative: true,
      strict: true,
    });
  } catch (error) {
    throw new UsageError(parseErrorMessage(error as Error, command, own), usageHint(command));
  }

  // `--help` wins over everything else, invalid values included.
  if (!parsed.values.help) checkChoices(command, parsed.values);

  // Each option has one type, so a repeated option is all strings or all booleans.
  const values = parsed.values as CommandInput['values'];

  return { values, positionals: parsed.positionals, passthrough, cwd };
}
