import type { ApplicationContextOptions } from '../../interfaces/application-context-options.interface';

/** `repl(AppModule, options)`. The context options (`logger`, `abortOnError`) apply to the boot. */
export interface ReplOptions extends ApplicationContextOptions {
  /** Default `'bunavel> '`. */
  prompt?: string;
  /**
   * Where input history is kept between sessions, relative to the current folder; `false`
   * keeps none. Default `.bunavel_repl_history`. Only a terminal session records history.
   */
  historyFile?: string | false;
  /** How many entries the history keeps. Default 1000. */
  historySize?: number;
  /** More globals for the session, next to the helpers: `{ users: UsersService }`. */
  context?: Record<string, unknown>;
  /** Default `process.stdin`. */
  input?: NodeJS.ReadableStream;
  /** Default `process.stdout`. */
  output?: NodeJS.WritableStream;
  /**
   * Line editing, history, Tab completion and Ctrl+C handling. Default: when both input and
   * output are terminals.
   */
  terminal?: boolean;
  /** Colored results. Default: when `terminal` is on and `NO_COLOR` isn't set. */
  colors?: boolean;
}
