import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { loadConfig } from '../config/load-config';
import { requireEntry, resolveProject } from '../config/resolve-project';
import type { Command } from '../interfaces/command.interface';
import { COMMAND_HEADERS } from './command.registry';
import type { LoadedConfig } from '../interfaces/config.interface';
import { childEnv } from '../utils/env';
import { c, CliError, log } from '../utils/logger';
import { runAttached } from '../utils/process';

/** The `bun` arguments for a start: watch/hot, inspector, env files, then the entry and app args. */
export function startArgs(
  entry: string,
  o: { watch?: boolean; hot?: boolean; debug?: string; envFile?: string[]; clearScreen?: boolean },
  passthrough: string[] = [],
): string[] {
  if (o.watch && o.hot) throw new CliError('Use --watch or --hot, not both.');

  return [
    ...(o.watch ? ['--watch'] : []),
    ...(o.hot ? ['--hot'] : []),
    ...((o.watch || o.hot) && o.clearScreen === false ? ['--no-clear-screen'] : []),
    ...(o.debug === undefined ? [] : [o.debug ? `--inspect=${o.debug}` : '--inspect']),
    ...(o.envFile ?? []).map((f) => `--env-file=${f}`),
    entry,
    ...passthrough,
  ];
}

export const startCommand: Command = {
  ...COMMAND_HEADERS.start,
  description:
    'Run an app with bun directly, no build step. The app loads its own env files; arguments ' +
    'after -- go to the app.',
  arguments: [
    {
      name: 'project',
      description: 'App to run, in a monorepo (default: defaultProject, or the only app)',
      complete: 'app',
    },
  ],
  usageSuffix: '[-- app args]',
  options: {
    watch: {
      type: 'boolean',
      short: 'w',
      description: 'Restart the process on file changes (bun --watch)',
    },
    hot: {
      type: 'boolean',
      description: 'Reload modules in place, keeping the server and globalThis (bun --hot)',
    },
    debug: {
      type: 'string',
      short: 'd',
      valueName: 'host:port',
      description: 'Start the inspector (bun --inspect); it prints a debug.bun.sh URL to open',
      complete: 'none',
    },
    'env-file': {
      type: 'string',
      multiple: true,
      valueName: 'file',
      description: 'Load this env file instead of .env, relative to the current folder',
      complete: 'file',
    },
    port: { type: 'string', valueName: 'n', description: 'Set PORT for the app', complete: 'none' },
    'clear-screen': {
      type: 'boolean',
      negatable: true,
      default: true,
      description: 'Clear the terminal when --watch or --hot restarts',
    },
    config: {
      type: 'string',
      short: 'c',
      valueName: 'file',
      description: 'Config file (default: bunavel.config.ts or bunavel.json, searched upward)',
      complete: 'file',
    },
  },
  examples: [
    { command: 'bunavel start -w', description: 'Restart on changes' },
    {
      command: 'bunavel start admin --port 3001 -d 9229',
      description: 'A monorepo app on port 3001, with the inspector on 9229',
    },
    { command: 'bunavel start -- --seed', description: 'Pass --seed to the app' },
  ],
  // `--debug 9229` and `--debug 127.0.0.1:9229` take the next argument; `--debug api` doesn't.
  bareValues: { debug: { value: '', next: /^(\d+|[\w.-]+:\d+|\[[\da-f:]+\]:\d+)$/i } },
  async run({ positionals, values, passthrough, cwd }) {
    const loaded = await loadConfig(cwd, values.config as string | undefined);
    const project = resolveProject(loaded, positionals[0]);
    const entry = requireEntry(project, loaded);
    const port = values.port as string | undefined;

    if (port !== undefined && !/^\d+$/.test(port))
      throw new CliError(`--port must be a number (got "${port}").`);

    const args = startArgs(
      relative(loaded.root, entry),
      {
        watch: values.watch as boolean | undefined,
        hot: values.hot as boolean | undefined,
        debug: values.debug as string | undefined,
        envFile: envFiles(values['env-file'] as string[] | undefined, cwd, loaded),
        clearScreen: values['clear-screen'] as boolean | undefined,
      },
      passthrough,
    );

    log.info(c.dim(`Starting ${project.name}: bun ${args.join(' ')}`));
    // The child loads .env files itself (the defaults, or exactly the --env-files given); what
    // Bun loaded into this process from them is not passed on, or it would beat --env-file.
    const env = childEnv(cwd, process.env, process.execArgv, log.warn);

    if (port) env.PORT = port;

    return runAttached([process.execPath, ...args], { cwd: loaded.root, env });
  },
};

/**
 * Absolute env files: `--env-file` relative to where the command runs, `start.envFile` relative to
 * the config. Each must exist, since Bun would skip a missing one silently.
 */
function envFiles(flag: string[] | undefined, cwd: string, loaded: LoadedConfig) {
  const files = flag
    ? flag.map((f) => resolve(cwd, f))
    : loaded.config.start?.envFile?.map((f) => resolve(loaded.root, f));
  const missing = files?.filter((f) => !existsSync(f)) ?? [];

  if (missing.length) {
    throw new CliError(`Env file not found: ${missing.map((f) => relative(cwd, f)).join(', ')}`);
  }

  return files;
}
