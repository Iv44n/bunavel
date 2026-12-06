import { join, relative } from 'node:path';
import { DEFAULT_LIBRARY_SCOPE } from '../cli.constants';
import { loadConfig } from '../config/load-config';
import { resolveProject } from '../config/resolve-project';
import type { Command } from '../interfaces/command.interface';
import type { LoadedConfig } from '../interfaces/config.interface';
import type { SchematicContext } from '../interfaces/schematic.interface';
import { findSchematic, SCHEMATICS } from '../schematics';
import { c, CliError, log } from '../utils/logger';
import { parseName } from '../utils/names';
import { printNotes, registerAll } from '../utils/register';
import { recoverInterrupted } from '../utils/commit';
import { stateFile, withLock } from '../utils/lock';
import { Tree } from '../utils/tree';

const schematicTable = () =>
  SCHEMATICS.map(
    (s) => `  ${s.name.padEnd(12)}${s.aliases.join(', ').padEnd(24)}${s.description}`,
  ).join('\n');

export const generateCommand: Command = {
  name: 'generate',
  aliases: ['g'],
  summary: 'Generate files from a schematic and register them in the nearest module',
  usage: `bunavel generate <schematic> <name> [options]

      --path <dir>     Folder under the project's source root
      --flat           No folder of its own (--no-flat to force one)
      --no-spec        Skip the .spec.ts file (--spec to force one)
  -d, --dry-run        Print the files and diffs; write nothing
  -p, --project <p>    Target project (monorepo)
      --skip-import    Don't register it in a module
      --scope <@s>     Package scope of a library (default @app; also --prefix)
  -c, --config <f>     Config file

Schematics (name, aliases):
${schematicTable()}`,
  options: {
    path: { type: 'string' },
    flat: { type: 'boolean' },
    spec: { type: 'boolean' },
    'dry-run': { type: 'boolean', short: 'd' },
    project: { type: 'string', short: 'p' },
    'skip-import': { type: 'boolean' },
    scope: { type: 'string' },
    prefix: { type: 'string' },
    config: { type: 'string', short: 'c' },
  },
  async run({ positionals, values, cwd }) {
    const [schematicName, rawName] = positionals;
    if (!schematicName) {
      log.info(`Usage: bunavel generate <schematic> <name>\n\n${schematicTable()}`);
      return 1;
    }
    const schematic = findSchematic(schematicName);
    if (!schematic)
      throw new CliError(`Unknown schematic "${schematicName}". Available:\n${schematicTable()}`);
    if (!rawName) throw new CliError(`Missing name: bunavel generate ${schematic.name} <name>`);
    if (positionals.length > 2) throw new CliError(`Unexpected argument "${positionals[2]}".`);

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
