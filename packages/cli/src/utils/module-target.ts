import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ENTRY_EXTENSIONS } from '../cli.constants';
import type { ResolvedProject } from '../interfaces/config.interface';
import { CliError } from './logger';

/**
 * The file exporting the root module: the one given (relative to `cwd`), else `app.module` in
 * the folder of the app's entry file (its sourceRoot when the entry is missing).
 */
export function moduleTarget(project: ResolvedProject, cwd: string, given?: string): string {
  if (given) {
    const file = resolve(cwd, given);

    if (!existsSync(file)) throw new CliError(`File not found: ${given}`);

    return file;
  }

  if (project.type === 'library')
    throw new CliError(`"${project.name}" is a library: name an app, or pass a module file.`);

  const dir = project.entryPath ? dirname(project.entryPath) : project.sourceRoot;
  const file = ENTRY_EXTENSIONS.map((ext) => join(dir, `app.module${ext}`)).find((f) =>
    existsSync(f),
  );

  if (file) return file;

  throw new CliError(
    `No app.module file in ${relative(cwd, dir) || '.'} (tried ${ENTRY_EXTENSIONS.join(', ')}). ` +
      'Pass the file that exports the root module: bunavel routes src/app.module.ts',
  );
}
