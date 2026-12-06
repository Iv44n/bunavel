import { parseArgs } from 'node:util';
import { buildCommand } from './commands/build.command';
import { generateCommand } from './commands/generate.command';
import { cliVersion, infoCommand, setFrameworkVersion } from './commands/info.command';
import { newCommand } from './commands/new.command';
import { startCommand } from './commands/start.command';
import type { Command, CommandInput } from './interfaces/command.interface';
import { c, CliError, log } from './utils/logger';

export const COMMANDS: Command[] = [
  newCommand,
  generateCommand,
  startCommand,
  buildCommand,
  infoCommand,
];

const findCommand = (name: string) =>
  COMMANDS.find((cmd) => cmd.name === name || cmd.aliases.includes(name));

function help(): string {
  const rows = COMMANDS.map((cmd) => {
    const names = [cmd.name, ...cmd.aliases].join(', ');
    return `  ${names.padEnd(16)}${cmd.summary}`;
  });
  return `${c.bold('bunavel')} ${cliVersion()}: NestJS-style apps on Bun

Usage: bunavel <command> [options]

Commands:
${rows.join('\n')}

Run bunavel <command> --help for its options.`;
}

/**
 * Prepares argv for parseArgs: combined short flags are split (`-wd` → `-w -d`, when every letter
 * is a known short flag), and optional-value flags get their value attached: `--debug 9229` →
 * `--debug=9229`, a bare `--debug` → `--debug=` (its default).
 */
function normalizeArgs(args: string[], command: Command): string[] {
  const bare = command.bareValues ?? {};
  const shorts = new Map(
    Object.entries(command.options)
      .filter(([, o]) => o.short)
      .map(([name, o]) => [o.short!, name]),
  );
  shorts.set('h', 'help');
  const split = args.flatMap((arg) =>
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

/** Parses argv for a command. Exported for tests. */
export function parseCommandArgs(command: Command, args: string[], cwd: string): CommandInput {
  const dashdash = args.indexOf('--');
  const own = dashdash < 0 ? args : args.slice(0, dashdash);
  const passthrough = dashdash < 0 ? [] : args.slice(dashdash + 1);
  try {
    const { values, positionals } = parseArgs({
      args: normalizeArgs(own, command),
      options: { ...command.options, help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
      allowNegative: true,
      strict: true,
    });
    return { values, positionals, passthrough, cwd };
  } catch (error) {
    throw new CliError(`${(error as Error).message}\n\nUsage: ${command.usage}`);
  }
}

export interface MainOptions {
  /** The `bunavel` package's version, passed by its bin (written into new projects). */
  bunavelVersion?: string;
}

/** Runs the CLI and resolves with the exit code. `argv` excludes `bun` and the script. */
export async function main(
  argv: string[],
  cwd = process.cwd(),
  options: MainOptions = {},
): Promise<number> {
  setFrameworkVersion(options.bunavelVersion);
  const [name, ...rest] = argv;
  if (!name || name === '--help' || name === '-h' || name === 'help') {
    const target = name === 'help' && rest[0] ? findCommand(rest[0]) : undefined;
    log.info(target ? `Usage: ${target.usage}` : help());
    return 0;
  }
  if (name === '--version' || name === '-v') {
    log.info(cliVersion());
    return 0;
  }
  const command = findCommand(name);
  if (!command) {
    log.error(`Unknown command "${name}".\n`);
    log.info(help());
    return 1;
  }
  try {
    const input = parseCommandArgs(command, rest, cwd);
    if (input.values.help) {
      log.info(`Usage: ${command.usage}`);
      return 0;
    }
    return await command.run(input);
  } catch (error) {
    if (error instanceof CliError) {
      log.error(error.message);
      return 1;
    }
    throw error;
  }
}
