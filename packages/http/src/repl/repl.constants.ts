/** The history file `repl()` keeps by default, in the current folder. */
export const HISTORY_FILE = '.bunavel_repl_history';

/** How many entries the history keeps by default. */
export const HISTORY_SIZE = 1000;

export const PROMPT = 'bunavel> ';

/** The prompt while an unfinished input (an open bracket, a template string) waits for more. */
export const CONTINUATION_PROMPT = '... ';

/** The file name evaluated code reports in stack traces. */
export const REPL_FILENAME = 'repl';

/** Dot commands, typed on a line of their own. */
export const REPL_COMMANDS = ['.break', '.exit', '.help'] as const;

/** The globals the REPL owns while it runs, restored when it ends. */
export const HELPER_NAMES = [
  'app',
  'get',
  'resolve',
  'select',
  'modules',
  'methods',
  'help',
  '_',
  '_error',
] as const;

export const EXIT_HINT = '(To exit, press Ctrl+C again or Ctrl+D or type .exit)';

export const HELP_TEXT = `Helpers:
  app                      the application context
  get(Token, options?)     a provider, as app.get() finds it
  resolve(Token, scope?)   a request-scoped or transient provider, as app.resolve()
  select(Module)           one module: select(UsersModule).get(UsersRepo)
  modules()                every module, with its imports, providers, controllers and exports;
                           modules({ internal: true }) adds the framework's own
  methods(instanceOrClass) the methods you can call on it
  help()                   this text
  _ / _error               the last result / the last error

The app's module, provider and controller classes are in scope by name (UsersService),
unless the name is taken by a global or by two classes: import those.

Top-level await works, and a result that is a promise is printed once it settles.
Declarations (const, let, class, function) last for the session; TypeScript types are
stripped. Import with import ... from '...' or await import('...').

Commands:
  .help    this text
  .break   drop an unfinished multi-line input
  .exit    close the app (shutdown hooks run) and leave; Ctrl+D does the same`;
