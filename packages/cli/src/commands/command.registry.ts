import type { Command, CommandHeader } from '../interfaces/command.interface';

/**
 * Every command's name, aliases and summary, known without loading its module: the top-level
 * help, "did you mean" and command completion read these, and only the command that runs (or is
 * completed) gets imported. A command module spreads its own header, so they can't drift.
 */
export const COMMAND_HEADERS = {
  new: {
    name: 'new',
    aliases: ['n'],
    summary: 'Create a new standard-mode app',
    group: 'create',
  },
  generate: {
    name: 'generate',
    aliases: ['g'],
    summary: 'Generate files from a schematic and register them in the nearest module',
    group: 'create',
  },
  routes: {
    name: 'routes',
    aliases: [],
    summary: "Write the route map a typed client (bunavel/client) reads from the app's controllers",
    group: 'create',
  },
  start: {
    name: 'start',
    aliases: [],
    summary: 'Run an app with Bun directly (no compile step)',
    group: 'run',
  },
  build: {
    name: 'build',
    aliases: [],
    summary: 'Bundle an app for production with Bun.build (or compile a single executable)',
    group: 'run',
  },
  repl: {
    name: 'repl',
    aliases: [],
    summary: 'Open a REPL on the booted app: resolve providers and call them',
    group: 'run',
  },
  outbox: {
    name: 'outbox',
    aliases: [],
    summary: 'Create, check or print the transactional outbox tables (migrate, status, sql)',
    group: 'other',
  },
  info: {
    name: 'info',
    aliases: ['i'],
    summary: 'Show Bun, OS and bunavel package versions',
    group: 'other',
  },
  completion: {
    name: 'completion',
    aliases: [],
    summary: 'Print or install the shell completion script',
    group: 'other',
  },
  help: {
    name: 'help',
    aliases: [],
    summary: 'Show help for a command',
    group: 'other',
  },
  __complete: {
    name: '__complete',
    aliases: [],
    summary: 'Completion candidates for the words typed so far (called by the shell scripts)',
    group: 'other',
    hidden: true,
  },
} as const satisfies Record<string, CommandHeader>;

export type CommandName = keyof typeof COMMAND_HEADERS;

const LOADERS: Record<CommandName, () => Promise<Command>> = {
  new: () => import('./new.command').then((m) => m.newCommand),
  generate: () => import('./generate.command').then((m) => m.generateCommand),
  routes: () => import('./routes.command').then((m) => m.routesCommand),
  start: () => import('./start.command').then((m) => m.startCommand),
  build: () => import('./build.command').then((m) => m.buildCommand),
  repl: () => import('./repl.command').then((m) => m.replCommand),
  outbox: () => import('./outbox.command').then((m) => m.outboxCommand),
  info: () => import('./info.command').then((m) => m.infoCommand),
  completion: () => import('./completion.command').then((m) => m.completionCommand),
  help: () => import('./help.command').then((m) => m.helpCommand),
  __complete: () => import('./complete.command').then((m) => m.completeCommand),
};

/** The headers, in help order. */
export const HEADERS: readonly CommandHeader[] = Object.values(COMMAND_HEADERS);

/** The header of a command by name or alias (hidden ones included: they still run). */
export function findHeader(name: string): CommandHeader | undefined {
  return HEADERS.find((h) => h.name === name || h.aliases.includes(name));
}

/** Imports a command's module. */
export function loadCommand(header: CommandHeader): Promise<Command> {
  return LOADERS[header.name as CommandName]();
}

/** Names and aliases of the visible commands: the candidates for suggestions and completion. */
export function commandWords(): string[] {
  return HEADERS.filter((h) => !h.hidden).flatMap((h) => [h.name, ...h.aliases]);
}
