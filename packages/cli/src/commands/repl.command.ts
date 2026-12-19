import { join, relative } from 'node:path';
import { loadConfig } from '../config/load-config';
import { resolveProject } from '../config/resolve-project';
import type { Command } from '../interfaces/command.interface';
import { childEnv } from '../utils/env';
import { envFiles } from '../utils/env-files';
import { c, log } from '../utils/logger';
import { runAttached } from '../utils/process';
import { replTarget } from '../utils/repl-target';
import { COMMAND_HEADERS } from './command.registry';

/** Imports a module file and opens the REPL on its root module (see the file). */
const RUNNER = join(import.meta.dir, '..', 'runners', 'repl.runner.ts');

export const replCommand: Command = {
  ...COMMAND_HEADERS.repl,
  description:
    'Boot the app without a server and open a REPL on it: get(UsersService), select(Module), ' +
    'modules(), methods(x), help(). With no file, runs repl.ts from the folder of the entry ' +
    'file if there is one (a script that calls repl() from bunavel/repl itself), else opens ' +
    'the REPL on the root module exported by app.module.ts there. A file named repl.ts is ' +
    'run as a script; any other file must export the root module (AppModule, a default ' +
    'export, or its only @Module() class). History is kept in .bunavel_repl_history.',
  arguments: [
    {
      name: 'entry',
      description: 'A repl.ts script, or a file exporting the root module',
      complete: 'file',
    },
  ],
  options: {
    project: {
      type: 'string',
      short: 'p',
      valueName: 'name',
      description: 'App to open, in a monorepo (default: defaultProject, or the only app)',
      complete: 'app',
    },
    'env-file': {
      type: 'string',
      multiple: true,
      valueName: 'file',
      description: 'Load this env file instead of .env, relative to the current folder',
      complete: 'file',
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
    { command: 'bunavel repl', description: 'src/repl.ts, else the module in src/app.module.ts' },
    { command: 'bunavel repl src/admin.module.ts', description: 'Another root module' },
    { command: 'bunavel repl -p admin', description: 'A monorepo app' },
  ],
  async run({ positionals, values, cwd }) {
    const loaded = await loadConfig(cwd, values.config as string | undefined);
    const project = resolveProject(loaded, values.project as string | undefined);
    const target = replTarget(project, cwd, positionals[0]);
    const files = envFiles(values['env-file'] as string[] | undefined, cwd, loaded) ?? [];
    const file = relative(loaded.root, target.file);
    const args = [
      ...files.map((f) => `--env-file=${f}`),
      ...(target.script ? [file] : [RUNNER, target.file]),
    ];

    log.info(c.dim(`Opening a REPL on ${project.name} (${file})`));
    // As start: the child loads its .env files itself.
    const env = childEnv(cwd, process.env, process.execArgv, log.warn);

    return runAttached([process.execPath, ...args], { cwd: loaded.root, env });
  },
};
