/**
 * What a value is, for shell completion: names from the config (`project`, or `app` for apps
 * only), the schematics, the CLI's commands, shells, file or folder paths, or a fixed list.
 */
export type CompletionKind =
  | 'project'
  | 'app'
  | 'schematic'
  | 'command'
  | 'shell'
  | 'file'
  | 'dir'
  | 'none'
  | readonly string[];

/**
 * One option. `type`, `short` and `multiple` go to `parseArgs`; the rest drives help, suggestions
 * and completion. `default` is shown in help only: commands apply their own defaults (often from
 * the config), so it's never passed to `parseArgs`.
 */
export interface OptionSpec {
  type: 'string' | 'boolean';
  short?: string;
  multiple?: boolean;
  description: string;
  /** Shown as `(default: ...)`. */
  default?: string | boolean;
  /** Accepted values: checked before the command runs, suggested on a typo, completed. */
  choices?: readonly string[];
  /** The value's name in help: `--config <file>`. Default `value`. */
  valueName?: string;
  /** Left out of help, suggestions and completion (still accepted). */
  hidden?: boolean;
  /** A boolean whose `--no-<name>` form means something: shown as `--[no-]<name>`. */
  negatable?: boolean;
  /** How to complete the value, when it isn't `choices`. */
  complete?: CompletionKind;
}

export type CommandOptions = Record<string, OptionSpec>;

/** A positional argument, for help and completion. */
export interface ArgumentSpec {
  name: string;
  description: string;
  required?: boolean;
  variadic?: boolean;
  complete?: CompletionKind;
}

export interface CommandExample {
  command: string;
  description: string;
}

/** An extra table in a command's help (the schematics of `generate`). */
export interface HelpSection {
  title: string;
  rows: [term: string, description: string][];
}

/** Parsed argv for one command. */
export interface CommandInput {
  positionals: string[];
  values: Record<string, string | boolean | string[] | boolean[] | undefined>;
  /** Everything after a bare `--`, passed through to the app. */
  passthrough: string[];
  cwd: string;
}

export type CommandGroup = 'create' | 'run' | 'other';

/** What the CLI knows about a command before loading its module. */
export interface CommandHeader {
  name: string;
  aliases: readonly string[];
  summary: string;
  group: CommandGroup;
  /** Left out of help, suggestions and completion (`__complete`). */
  hidden?: boolean;
}

export interface Command extends CommandHeader {
  /** A longer description under the usage line; `summary` when not given. */
  description?: string;
  arguments?: ArgumentSpec[];
  /** Appended to the generated usage line: `[-- app args]`. */
  usageSuffix?: string;
  options: CommandOptions;
  examples?: CommandExample[];
  /** Extra tables, computed when help is shown. */
  sections?: () => HelpSection[];
  /** Free text before the usage line or after everything else (commander's `addHelpText`). */
  helpText?: { before?: string; after?: string };
  /**
   * String options whose value is optional: `value` is what a bare flag means (`--debug` → ''),
   * and a following argument matching `next` is taken as the value (`--debug 9229`).
   */
  bareValues?: Record<string, { value: string; next?: RegExp }>;
  /** Resolves with the process exit code. */
  run(input: CommandInput): Promise<number>;
}
