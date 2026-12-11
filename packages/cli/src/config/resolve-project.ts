import { existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { DEFAULT_ENTRY_FILE, DEFAULT_SOURCE_ROOT, ENTRY_EXTENSIONS } from '../cli.constants';
import type { LoadedConfig, ResolvedProject } from '../interfaces/config.interface';
import { CliError } from '../utils/logger';

/** `src/main` → `src/main.ts` (first extension that exists), or the path as given if it has one. */
export function resolveEntry(sourceRoot: string, entryFile: string): string | undefined {
  const base = join(sourceRoot, entryFile);

  if (extname(entryFile)) return existsSync(base) ? base : undefined;

  for (const ext of ENTRY_EXTENSIONS) if (existsSync(base + ext)) return base + ext;

  return undefined;
}

/**
 * The project a command works on: the named one, else `defaultProject`, else the only app.
 * Standard-mode configs (no `projects`) have a single project rooted at the workspace.
 */
export function resolveProject(loaded: LoadedConfig, name?: string): ResolvedProject {
  const { root, config } = loaded;
  const projects = config.projects;

  if (!projects || Object.keys(projects).length === 0) {
    if (name) {
      throw new CliError(
        `There is no project "${name}": this is a standard-mode project (no projects in its config).`,
      );
    }

    const sourceRoot = join(root, config.sourceRoot ?? DEFAULT_SOURCE_ROOT);

    return {
      name: basename(root),
      type: 'app',
      root,
      sourceRoot,
      entryPath: resolveEntry(sourceRoot, config.entryFile ?? DEFAULT_ENTRY_FILE),
      build: { ...config.build },
    };
  }

  const apps = Object.entries(projects).filter(([, p]) => p.type === 'app');
  const chosen = name ?? config.defaultProject ?? (apps.length === 1 ? apps[0]![0] : undefined);

  if (!chosen) {
    throw new CliError(
      `Name a project: ${Object.keys(projects).join(', ')} (or set defaultProject in the config).`,
    );
  }

  const project = projects[chosen];

  if (!project) {
    throw new CliError(
      `There is no project "${chosen}". Projects: ${Object.keys(projects).join(', ')}.`,
    );
  }

  const sourceRoot = join(root, project.sourceRoot);

  return {
    name: chosen,
    type: project.type,
    root: join(root, project.root),
    sourceRoot,
    entryPath:
      project.type === 'app'
        ? resolveEntry(sourceRoot, project.entryFile ?? DEFAULT_ENTRY_FILE)
        : undefined,
    build: { ...config.build, ...project.build },
  };
}

/** The entry file of an app, or a clear error when it's a library or the file is missing. */
export function requireEntry(project: ResolvedProject, loaded: LoadedConfig): string {
  if (project.type === 'library') {
    throw new CliError(
      `"${project.name}" is a library: libraries have no entry file. Name an app instead.`,
    );
  }

  if (!project.entryPath) {
    const entry =
      loaded.config.projects?.[project.name]?.entryFile ??
      loaded.config.entryFile ??
      DEFAULT_ENTRY_FILE;

    throw new CliError(
      `Entry file not found: ${join(project.sourceRoot, entry)}{${ENTRY_EXTENSIONS.join(',')}}. ` +
        'Set entryFile (and sourceRoot) in the config.',
    );
  }

  return project.entryPath;
}
