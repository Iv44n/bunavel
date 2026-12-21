import { dirname, join, relative, resolve } from 'node:path';
import { loadConfig } from '../config/load-config';
import { resolveProject } from '../config/resolve-project';
import type { Command } from '../interfaces/command.interface';
import { childEnv } from '../utils/env';
import { envFiles } from '../utils/env-files';
import { c, log } from '../utils/logger';
import { moduleTarget } from '../utils/module-target';
import { runAttached } from '../utils/process';
import { COMMAND_HEADERS } from './command.registry';

/** Boots the root module and writes (or checks) the map (see the file). */
const RUNNER = join(import.meta.dir, '..', 'runners', 'routes.runner.ts');

export const routesCommand: Command = {
  ...COMMAND_HEADERS.routes,
  description:
    'Boot the app without a server and write the route map bunavel/client types its calls ' +
    "with: each 'METHOD /path' mapped to its controller method, so params, query, body and " +
    'results come from the controllers themselves. Rerun it when routes are added, removed or ' +
    "renamed; a handler's schemas and return type need no rerun. With no file, uses " +
    'app.module.ts in the folder of the entry file. Routes are read as the module declares ' +
    'them: give the client a base URL that includes a global prefix.',
  arguments: [
    { name: 'module', description: 'The file exporting the root module', complete: 'file' },
  ],
  options: {
    out: {
      type: 'string',
      short: 'o',
      valueName: 'file',
      description: 'The map to write, relative to the current folder',
      default: 'api.routes.ts next to the module file',
      complete: 'file',
    },
    check: {
      type: 'boolean',
      description: 'Write nothing; exit 1 when the map is out of date (for CI)',
    },
    project: {
      type: 'string',
      short: 'p',
      valueName: 'name',
      description: 'App to read, in a monorepo (default: defaultProject, or the only app)',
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
    { command: 'bunavel routes', description: 'Write src/api.routes.ts' },
    { command: 'bunavel routes --check', description: 'Exit 1 when it is out of date (CI)' },
    {
      command: 'bunavel routes -o ../web/src/api.routes.ts',
      description: 'Write it into another package',
    },
  ],
  async run({ positionals, values, cwd }) {
    const loaded = await loadConfig(cwd, values.config as string | undefined);
    const project = resolveProject(loaded, values.project as string | undefined);
    const file = moduleTarget(project, cwd, positionals[0]);
    const out = values.out
      ? resolve(cwd, values.out as string)
      : join(dirname(file), 'api.routes.ts');
    const files = envFiles(values['env-file'] as string[] | undefined, cwd, loaded) ?? [];
    const args = [
      ...files.map((f) => `--env-file=${f}`),
      RUNNER,
      file,
      out,
      dirname(file),
      ...(values.check ? ['--check'] : []),
    ];

    log.info(c.dim(`Reading the routes of ${project.name} (${relative(loaded.root, file)})`));
    // As repl: the child loads its .env files itself.
    const env = childEnv(cwd, process.env, process.execArgv, log.warn);

    return runAttached([process.execPath, ...args], { cwd: loaded.root, env });
  },
};
