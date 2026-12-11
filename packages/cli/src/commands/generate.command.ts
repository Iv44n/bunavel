import { join, relative } from 'node:path';
import { DEFAULT_LIBRARY_SCOPE } from '../cli.constants';
import { loadConfig } from '../config/load-config';
import { resolveProject } from '../config/resolve-project';
import { usageHint, UsageError } from '../help/errors';
import { formatCommandHelp } from '../help/help.formatter';
import { didYouMean } from '../help/suggest';
import type { Command } from '../interfaces/command.interface';
import { COMMAND_HEADERS } from './command.registry';
import type { LoadedConfig } from '../interfaces/config.interface';
import type { SchematicContext } from '../interfaces/schematic.interface';
import { findSchematic, SCHEMATICS } from '../schematics';
import { c, CliError, log } from '../utils/logger';
import { parseName } from '../utils/names';
import { printNotes, registerAll } from '../utils/register';
import { recoverInterrupted } from '../utils/commit';
import { stateFile, withLock } from '../utils/lock';
import { Tree } from '../utils/tree';

/** The schematics table of `generate --help`: `service (s, provider)`. */
const schematicRows = (): [string, string][] =>
  SCHEMATICS.map((s) => [
    s.aliases.length ? `${s.name} (${s.aliases.join(', ')})` : s.name,
    s.description,
  ]);

const schematicWords = () => SCHEMATICS.flatMap((s) => [s.name, ...s.aliases]);

export const generateCommand: Command = {
  ...COMMAND_HEADERS.generate,
  description:
    'Write the files of a schematic and add the class to the closest module, walking up from ' +
    'the new file. ' +
    'The name may include folders (admin/audit-log).',
  arguments: [
    {
      name: 'schematic',
      required: true,
      description: 'What to generate: a schematic name or alias (listed below)',
      complete: 'schematic',
    },
    {
      name: 'name',
      required: true,
      description: 'Name of the class, file and folder, in any casing',
      complete: 'none',
    },
  ],
  options: {
    path: {
      type: 'string',
      valueName: 'dir',
      description: "Folder under the project's source root",
      complete: 'none',
    },
    flat: {
      type: 'boolean',
      negatable: true,
      description: 'No folder of its own (default from generateOptions.flat, else false)',
    },
    spec: {
      type: 'boolean',
      negatable: true,
      description: 'Write a .spec.ts file (default from generateOptions.spec, else true)',
    },
    'dry-run': {
      type: 'boolean',
      short: 'd',
      description: 'Print the files and a diff of every edited file; write nothing',
    },
    project: {
      type: 'string',
      short: 'p',
      valueName: 'project',
      description: 'Target project, in a monorepo (default: defaultProject)',
      complete: 'project',
    },
    'skip-import': { type: 'boolean', description: "Don't register it in a module" },
    scope: {
      type: 'string',
      valueName: '@scope',
      description: 'Package scope of a library (default: libraryScope, else @app)',
      complete: 'none',
    },
    prefix: { type: 'string', hidden: true, description: 'Alias of --scope' },
    config: {
      type: 'string',
      short: 'c',
      valueName: 'file',
      description: 'Config file (default: bunavel.config.ts or bunavel.json, searched upward)',
      complete: 'file',
    },
  },
  sections: () => [{ title: 'Schematics', rows: schematicRows() }],
  examples: [
    {
      command: 'bunavel g resource products',
      description: 'A CRUD module, controller, service and zod DTOs, registered in AppModule',
    },
    {
      command: 'bunavel g s admin/audit-log --dry-run',
      description: 'Preview a service in src/admin/audit-log/',
    },
    {
      command: 'bunavel g app admin',
      description: 'Add an app (converts the project to a monorepo the first time)',
    },
  ],
  async run({ positionals, values, cwd }) {
    const [schematicName, rawName] = positionals;

    if (!schematicName) {
      log.info(formatCommandHelp(generateCommand));

      return 1;
    }

    const schematic = findSchematic(schematicName);

    if (!schematic) {
      throw new UsageError(
        `Unknown schematic "${schematicName}".${didYouMean(schematicName, schematicWords())}`,
        'Run "bunavel generate --help" for the list of schematics.',
      );
    }

    if (!rawName) {
      throw new UsageError(
        `Missing name: bunavel generate ${schematic.name} <name>`,
        usageHint(generateCommand),
      );
    }

    if (positionals.length > 2)
      throw new UsageError(`Unexpected argument "${positionals[2]}".`, usageHint(generateCommand));

    const name = rawName;
    const configFile = values.config as string | undefined;
    const dryRun = Boolean(values['dry-run']);

    /** Everything from reading the config to writing, so it can run under the lock. */
    const generate = async (loaded: LoadedConfig): Promise<string[]> => {
      const names = parseName(name);
      const journal = dryRun ? undefined : stateFile(loaded.root, 'journal');
      const tree = new Tree(loaded.root, { journal });
      const defaults = loaded.config.generateOptions ?? {};
      const spec = (values.spec as boolean | undefined) ?? defaults.spec ?? true;
      const flat = (values.flat as boolean | undefined) ?? defaults.flat ?? false;
      let scope = (values.scope ??
        values.prefix ??
        loaded.config.libraryScope ??
        DEFAULT_LIBRARY_SCOPE) as string;

      if (!scope.startsWith('@')) scope = `@${scope}`;

      if (!/^@[a-z0-9][a-z0-9._-]*$/.test(scope))
        throw new CliError(`--scope must look like @app (got "${scope}").`);

      let sourceRoot = loaded.root;
      let dir = loaded.root;

      if (!schematic.workspace) {
        if (names.dirs.length && schematic.folder === false && values.path) {
          throw new CliError('Give the folder either in the name or with --path, not both.');
        }

        sourceRoot = resolveProject(loaded, values.project as string | undefined).sourceRoot;
        const base = join(
          sourceRoot,
          (values.path as string | undefined) ?? schematic.defaultPath ?? '',
        );

        if (relative(loaded.root, base).startsWith('..'))
          throw new CliError('--path must stay inside the workspace.');

        dir = join(base, ...names.dirs, flat || schematic.folder === false ? '' : names.kebab);
      }

      const ctx: SchematicContext = {
        root: loaded.root,
        sourceRoot,
        names,
        dir,
        spec,
        flat,
        tree,
        loaded,
        scope,
      };
      const result = await schematic.run(ctx);
      const notes: string[] = [];

      if (result.register?.length && !values['skip-import']) {
        notes.push(...(await registerAll(tree, result.register, sourceRoot)));
      }

      if (dryRun) {
        tree.report({ diffs: true });
        log.info(c.yellow('\nDry run: nothing was written.'));
      } else {
        await tree.commit();
        tree.report();
      }

      return [...notes, ...(result.notes ?? []).map((n) => c.dim(n))];
    };

    const first = await loadConfig(cwd, configFile);
    // Read, edit and write under a per-workspace lock, re-reading the config inside it:
    // concurrent runs would otherwise each edit a copy of the module (or the config, for
    // `g app`/`g lib`) read before the others wrote theirs.
    const notes = dryRun
      ? await generate(first)
      : await withLock(first.root, async () => {
          // A run killed while writing left a journal: undo it before anything else.
          const recovered = await recoverInterrupted(stateFile(first.root, 'journal'), first.root);

          if (recovered) log.warn(recovered);

          return generate(await loadConfig(cwd, configFile, { quiet: true }));
        });

    printNotes(notes);

    return 0;
  },
};
