import { basename, join } from 'node:path';
import { APPS_DIR, DEFAULT_ENTRY_FILE, DEFAULT_SOURCE_ROOT, LIBS_DIR } from '../cli.constants';
import { projectTsconfigJson } from '../schematics/files/application.files';
import type { BunavelConfig, LoadedConfig } from '../interfaces/config.interface';
import { CliError } from './logger';
import { kebab } from './names';
import type { Tree } from './tree';
import { readJson, writeJson } from './workspace';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The default app's name after conversion: the package name without its scope. */
export async function defaultAppName(tree: Tree, root: string): Promise<string> {
  const pkg = await readJson(tree, join(root, 'package.json'));
  const name = typeof pkg?.name === 'string' ? pkg.name.replace(/^@[^/]+\//, '') : basename(root);

  return kebab(name) || 'app';
}

/**
 * Converts a standard project to monorepo mode: the app moves to
 * `apps/<package name>` (src and test together, so relative imports keep working), gets its own
 * tsconfig.app.json, and becomes the default project. Returns the new config (not yet written).
 * A config already in monorepo mode is returned as is.
 */
export async function ensureMonorepo(
  tree: Tree,
  loaded: LoadedConfig,
): Promise<{ config: BunavelConfig; converted?: string; notes: string[] }> {
  const { root, config } = loaded;

  if (config.monorepo || config.projects) {
    return { config: structuredClone({ ...config, monorepo: true }), notes: [] };
  }

  const sourceRoot = config.sourceRoot ?? DEFAULT_SOURCE_ROOT;
  const src = join(root, sourceRoot);

  if (!tree.isDirectory(src)) {
    throw new CliError(
      `Can't convert to a monorepo: ${sourceRoot}/ not found. Conversion needs the standard layout (src/main.ts).`,
    );
  }

  if (sourceRoot.includes('/') || sourceRoot.includes('\\')) {
    throw new CliError(
      `Can't convert to a monorepo: sourceRoot "${sourceRoot}" is nested; move it to the root first.`,
    );
  }

  if (tree.exists(join(root, APPS_DIR))) {
    throw new CliError(`Can't convert to a monorepo: ${APPS_DIR}/ already exists.`);
  }

  const name = await defaultAppName(tree, root);
  const appRoot = `${APPS_DIR}/${name}`;

  tree.move(src, join(root, appRoot, 'src'));

  if (tree.isDirectory(join(root, 'test')))
    tree.move(join(root, 'test'), join(root, appRoot, 'test'));

  tree.create(join(root, appRoot, 'tsconfig.app.json'), projectTsconfigJson());

  const tsconfigPath = join(root, 'tsconfig.json');
  const tsconfig = await readJson(tree, tsconfigPath);

  if (tsconfig) {
    const include = Array.isArray(tsconfig.include) ? (tsconfig.include as string[]) : [];
    const kept = include.filter(
      (p) =>
        p !== sourceRoot &&
        p !== 'test' &&
        !p.startsWith(`${sourceRoot}/`) &&
        !p.startsWith('test/'),
    );

    tsconfig.include = [...new Set([APPS_DIR, LIBS_DIR, ...kept])];
    // `paths` into the moved folders follow them: `./src/shared/*` → `./apps/<name>/src/shared/*`.
    const options = tsconfig.compilerOptions as Record<string, unknown> | undefined;
    const paths = options?.paths as Record<string, unknown> | undefined;

    if (paths) {
      const moved = new RegExp(`^(\\./)?(${escapeRe(sourceRoot)}|test)(/|$)`);

      for (const [key, targets] of Object.entries(paths)) {
        if (!Array.isArray(targets)) continue;

        paths[key] = targets.map((t: unknown) =>
          typeof t === 'string' && moved.test(t) ? `./${appRoot}/${t.replace(/^\.\//, '')}` : t,
        );
      }
    }

    await writeJson(tree, tsconfigPath, tsconfig);
  }

  const pkgPath = join(root, 'package.json');
  const pkg = await readJson(tree, pkgPath);
  const scripts = pkg?.scripts as Record<string, string> | undefined;

  if (pkg && scripts?.['start:prod'] === 'bun dist/main.js') {
    scripts['start:prod'] = `bun dist/${appRoot}/main.js`;
    await writeJson(tree, pkgPath, pkg);
  }

  const stale = Object.entries(scripts ?? {})
    .filter(([, cmd]) => new RegExp(`(^|[\\s'"=./])(${escapeRe(sourceRoot)}|test)/`).test(cmd))
    .map(([script]) => script);
  const notes = stale.length
    ? [
        `These package.json scripts still mention ${sourceRoot}/ or test/, now under ${appRoot}/: ${stale.join(', ')}.`,
      ]
    : [];

  const { entryFile } = config;
  const rest = { ...config };

  delete rest.sourceRoot;
  delete rest.entryFile;

  return {
    converted: name,
    notes,
    config: {
      ...rest,
      monorepo: true,
      defaultProject: name,
      projects: {
        [name]: {
          type: 'app',
          root: appRoot,
          sourceRoot: `${appRoot}/src`,
          entryFile: entryFile ?? DEFAULT_ENTRY_FILE,
        },
      },
    },
  };
}
