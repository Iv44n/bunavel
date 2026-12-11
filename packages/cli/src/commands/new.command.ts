import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  NEW_PROJECT_DEPENDENCIES,
  NEW_PROJECT_DEV_DEPENDENCIES,
  PACKAGE_MANAGERS,
  type PackageManager,
} from '../cli.constants';
import { newConfigFile } from '../config/write-config';
import type { Command } from '../interfaces/command.interface';
import * as files from '../schematics/files/application.files';
import { usageHint, UsageError } from '../help/errors';
import { c, CliError, log } from '../utils/logger';
import { parseName } from '../utils/names';
import { runAttached } from '../utils/process';
import { Tree } from '../utils/tree';
import { frameworkVersion } from '../utils/version';
import { COMMAND_HEADERS } from './command.registry';

/** Writes a standard-mode project into `dir` (pending in `tree`). */
export function scaffoldProject(
  tree: Tree,
  dir: string,
  name: string,
  pm: PackageManager,
  { spec = true } = {},
) {
  const at = (...parts: string[]) => join(dir, ...parts);

  tree.create(
    at('package.json'),
    files.packageJson({
      name,
      bunavelVersion: `^${frameworkVersion()}`,
      dependencies: { ...NEW_PROJECT_DEPENDENCIES },
      devDependencies: { ...NEW_PROJECT_DEV_DEPENDENCIES },
    }),
  );
  tree.create(at('tsconfig.json'), files.tsconfigJson(['src', 'test']));
  tree.create(at('bunavel.config.ts'), newConfigFile({ sourceRoot: 'src', entryFile: 'main' }));
  tree.create(at('.gitignore'), files.gitignore());
  tree.create(at('README.md'), files.readme(name, pm));
  tree.create(at('src', 'main.ts'), files.mainTs());
  tree.create(at('src', 'app.module.ts'), files.appModuleTs());
  tree.create(at('src', 'app.controller.ts'), files.appControllerTs());
  tree.create(at('src', 'app.service.ts'), files.appServiceTs());

  if (spec) {
    tree.create(at('src', 'app.controller.spec.ts'), files.appControllerSpecTs());
    tree.create(at('test', 'app.e2e.spec.ts'), files.appE2eSpecTs());
  }
}

export const newCommand: Command = {
  ...COMMAND_HEADERS.new,
  description:
    'Create a standard-mode app: package.json, tsconfig.json, bunavel.config.ts, src/main.ts, an ' +
    'app module, controller and service, with a spec and an e2e spec. Then git init and install.',
  arguments: [
    {
      name: 'name',
      required: true,
      description: 'Package name; @scope/name creates ./name with that package name',
      complete: 'none',
    },
  ],
  options: {
    directory: {
      type: 'string',
      valueName: 'dir',
      description: 'Where to create it (default: ./<name>)',
      complete: 'dir',
    },
    'skip-install': { type: 'boolean', short: 's', description: "Don't install dependencies" },
    'skip-git': { type: 'boolean', short: 'g', description: "Don't run git init" },
    'package-manager': {
      type: 'string',
      short: 'p',
      valueName: 'pm',
      description: 'Package manager to install with',
      choices: PACKAGE_MANAGERS,
      default: 'bun',
    },
    'skip-tests': { type: 'boolean', short: 't', description: 'No spec files' },
    'dry-run': { type: 'boolean', short: 'd', description: 'Print the files; write nothing' },
  },
  examples: [
    { command: 'bunavel new shop', description: 'Scaffold, git init and bun install' },
    {
      command: 'bunavel new @acme/shop -p pnpm --skip-git',
      description: 'A scoped package in ./shop, installed with pnpm, no git',
    },
  ],
  async run({ positionals, values, cwd }) {
    const raw = positionals[0];

    if (!raw) throw new UsageError('Missing name: bunavel new <name>', usageHint(newCommand));

    // `new @acme/shop`: the package is @acme/shop, the folder ./shop.
    const scoped = /^(@[a-z0-9][a-z0-9._-]*)\/([^/]+)$/.exec(raw);
    const names = parseName(basename(scoped ? scoped[2]! : raw), { allowReserved: true });
    const packageName = scoped ? `${scoped[1]}/${names.kebab}` : names.kebab;
    // parseArgs checked it against `choices`.
    const pm = ((values['package-manager'] as string | undefined) ?? 'bun') as PackageManager;
    const dir = resolve(
      cwd,
      (values.directory as string | undefined) ?? (scoped ? scoped[2]! : raw),
    );

    if (existsSync(dir) && !statSync(dir).isDirectory())
      throw new CliError(`${dir} already exists and is a file.`);

    if (existsSync(dir) && readdirSync(dir).length > 0)
      throw new CliError(`${dir} already exists and isn't empty.`);

    const tree = new Tree(cwd);

    scaffoldProject(tree, dir, packageName, pm, { spec: !values['skip-tests'] });

    if (values['dry-run']) {
      tree.report();
      log.info(c.yellow('\nDry run: nothing was written.'));

      return 0;
    }

    await tree.commit();
    tree.report();

    if (!values['skip-git']) await gitInit(dir);

    let code = 0;

    if (!values['skip-install']) {
      log.info(c.dim(`\nInstalling dependencies with ${pm}...`));
      code = await runAttached([pm, 'install'], { cwd: dir });

      if (code !== 0) log.warn(`${pm} install failed (exit ${code}). Run it yourself in ${dir}.`);
    }

    const rel = tree.rel(dir);

    log.success(`\nCreated ${packageName}.`);
    log.info(
      `  cd ${rel}\n${values['skip-install'] ? `  ${pm} install\n` : ''}  ${pm} run start:dev`,
    );

    return code;
  },
};

/** `git init`, unless the folder is already inside a repository (no nested .git). */
async function gitInit(dir: string): Promise<void> {
  const inside = await Bun.$`git rev-parse --is-inside-work-tree`
    .cwd(dirname(dir))
    .quiet()
    .nothrow();

  if (inside.exitCode === 0 && inside.stdout.toString().trim() === 'true') {
    log.info(c.dim('Inside an existing git repository: skipped git init.'));

    return;
  }

  const git = await Bun.$`git init --quiet`.cwd(dir).quiet().nothrow();

  if (git.exitCode !== 0) {
    log.warn(`git init failed (${git.stderr.toString().trim() || 'is git installed?'}); skipped.`);
  }
}
