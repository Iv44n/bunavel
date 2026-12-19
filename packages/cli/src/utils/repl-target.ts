import { existsSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { ENTRY_EXTENSIONS } from '../cli.constants';
import type { ResolvedProject } from '../interfaces/config.interface';
import type { ReplTarget } from '../interfaces/repl-target.interface';
import { CliError } from './logger';

const isScript = (file: string) => basename(file, extname(file)) === 'repl';

/**
 * The file given (relative to `cwd`), else, in the folder of the app's entry file (its
 * sourceRoot when the entry is missing), `repl.ts` and then `app.module.ts`.
 */
export function replTarget(project: ResolvedProject, cwd: string, given?: string): ReplTarget {
  if (given) {
    const file = resolve(cwd, given);

    if (!existsSync(file)) throw new CliError(`File not found: ${given}`);

    return { file, script: isScript(file) };
  }

  if (project.type === 'library')
    throw new CliError(`"${project.name}" is a library: name an app, or pass a module file.`);

  const dir = project.entryPath ? dirname(project.entryPath) : project.sourceRoot;
  // Each extension in turn: resolveEntry() would take `.module` for the extension.
  const find = (base: string) =>
    ENTRY_EXTENSIONS.map((ext) => join(dir, base + ext)).find((f) => existsSync(f));
  const script = find('repl');

  if (script) return { file: script, script: true };

  const module = find('app.module');

  if (module) return { file: module, script: false };

  const where = relative(cwd, dir) || '.';

  throw new CliError(
    `No repl or app.module file in ${where} (tried ${ENTRY_EXTENSIONS.join(', ')}). ` +
      'Pass the file that exports the root module: bunavel repl src/app.module.ts',
  );
}
