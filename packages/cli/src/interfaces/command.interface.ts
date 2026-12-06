import type { ParseArgsConfig } from 'node:util';

export type CommandOptions = NonNullable<ParseArgsConfig['options']>;

/** Parsed argv for one command. */
export interface CommandInput {
  positionals: string[];
  values: Record<string, string | boolean | string[] | boolean[] | undefined>;
  /** Everything after a bare `--`, passed through to the app. */
  passthrough: string[];
  cwd: string;
}

export interface Command {
  name: string;
  aliases: string[];
  summary: string;
  /** Shown by `bunavel <command> --help`. */
  usage: string;
  options: CommandOptions;
  /**
   * String options whose value is optional: `value` is what a bare flag means (`--debug` → ''),
   * and a following argument matching `next` is taken as the value (`--debug 9229`).
   */
  bareValues?: Record<string, { value: string; next?: RegExp }>;
  /** Resolves with the process exit code. */
  run(input: CommandInput): Promise<number>;
}
