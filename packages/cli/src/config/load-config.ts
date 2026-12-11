import { existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG_FILES } from '../cli.constants';
import type { BunavelConfig, LoadedConfig } from '../interfaces/config.interface';
import { c, CliError, log } from '../utils/logger';
import { resolves } from '../utils/packages';
import { tokenize, type Token } from '../utils/ts-scanner';
import { validateConfig } from './validate-config';

const CLI_SPECIFIERS = new Set(['bunavel/cli', '@bunavel/cli/config']);
const OWN_CONFIG_MODULE = join(import.meta.dir, 'index.ts').replaceAll('\\', '/');
const pluginFor = new Set<string>();

/**
 * The string tokens that are module specifiers of `bunavel/cli`: `from '...'`, `import '...'`,
 * `import('...')` (ESM), or `require('...')` (CommonJS). Other strings and comments don't count.
 */
function cliSpecifiers(tokens: Token[]): { token: Token; esm: boolean }[] {
  const out: { token: Token; esm: boolean }[] = [];

  tokens.forEach((t, k) => {
    if (t.kind !== 'string' || !CLI_SPECIFIERS.has(t.text.slice(1, -1))) return;

    const prev = tokens[k - 1]?.text;
    const call = prev === '(' ? tokens[k - 2]?.text : undefined;

    if (prev === 'from' || prev === 'import' || call === 'import')
      out.push({ token: t, esm: true });
    else if (call === 'require') out.push({ token: t, esm: false });
  });

  return out;
}

/** The config's source with its `bunavel/cli` import specifiers pointing at this CLI's module. */
export function rewriteConfigSource(source: string): string {
  let tokens: Token[];

  try {
    tokens = tokenize(source);
  } catch {
    return source;
  }

  let out = source;

  for (const { token } of cliSpecifiers(tokens).reverse()) {
    const q = token.text[0]!;

    out = out.slice(0, token.start) + q + OWN_CONFIG_MODULE + q + out.slice(token.end);
  }

  return out;
}

/**
 * An ES module config that imports `bunavel/cli` gets the specifier served by this CLI's own
 * config module, through a Bun runtime plugin for that one file that rewrites it as the file
 * loads. So a config loads before `bun install` (a fresh clone, `bunx` from the global cache)
 * without Bun trying to auto-install `bunavel`, and always matches the CLI reading it. Safe:
 * `defineConfig` only returns its argument. The config's own relative imports resolve as usual.
 * Other configs (CommonJS, no `bunavel/cli` import) load untouched: a plugin's `onLoad` can't
 * pass a CommonJS module through.
 */
function prepareConfigImport(file: string, source: string): void {
  let specifiers: { token: Token; esm: boolean }[] = [];

  try {
    specifiers = cliSpecifiers(tokenize(source));
  } catch {
    return;
  }

  if (specifiers.some((s) => !s.esm) && !resolves('bunavel/cli', dirname(file) + sep)) {
    throw new CliError(
      `${basename(file)} uses require('bunavel/cli'), which needs bunavel installed (bun install). ` +
        "An ES module config (import { defineConfig } from 'bunavel/cli'; export default ...) loads without it.",
    );
  }

  if (!specifiers.some((s) => s.esm) || pluginFor.has(file)) return;

  pluginFor.add(file);
  const filter = new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

  Bun.plugin({
    name: `bunavel-config:${file}`,
    setup(build) {
      build.onLoad({ filter }, async (args) => ({
        contents: rewriteConfigSource(await Bun.file(args.path).text()),
        loader: /\.[cm]?tsx?$/.test(args.path) ? 'ts' : 'js',
      }));
    },
  });
}

/** Reads one config file: TypeScript/JavaScript run natively by Bun, or JSON. */
export async function readConfigFile(file: string): Promise<unknown> {
  const name = basename(file);
  const source = await Bun.file(file).text();

  if (file.endsWith('.json')) {
    try {
      return JSON.parse(source);
    } catch (error) {
      throw new CliError(`${name} is not valid JSON: ${(error as Error).message}`);
    }
  }

  try {
    prepareConfigImport(file, source);
    // A fresh module each time, in case the file changed within one process. (A query string
    // doesn't do it for plugin-loaded modules: Bun caches those by path.)
    delete require.cache[file];
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    // `export default` of a Promise (an async config) is awaited.
    const config: unknown = await mod.default;

    if (config === undefined)
      throw new Error('it has no default export (export default defineConfig({...}))');

    return config;
  } catch (error) {
    if (error instanceof CliError) throw error;

    throw new CliError(`Couldn't load ${name}: ${(error as Error).message}`);
  }
}

const loadValid = async (file: string) =>
  validateConfig(await readConfigFile(file), basename(file));

/** The config files in `dir`, in lookup order. */
function configFilesIn(dir: string): string[] {
  return CONFIG_FILES.map((n) => join(dir, n)).filter((f) => existsSync(f));
}

const contains = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);

/**
 * The config that governs `cwd`, walking up. The walk stops at the first folder with a
 * package.json (a project of its own), except for a monorepo config further up whose
 * `projects` include `cwd` (a library has a package.json of its own).
 */
async function findConfig(cwd: string): Promise<LoadedConfig | undefined> {
  let boundary: string | undefined;

  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const files = configFilesIn(dir);

    if (files.length) {
      const file = files[0]!;

      if (files.length > 1) {
        log.warn(
          `Both ${files.map((f) => basename(f)).join(' and ')} exist in ${dir}; using ${basename(file)}.`,
        );
      }

      if (!boundary) return { root: dir, file, config: await loadValid(file) };

      // Past a project boundary, a config that fails to load or validate isn't this project's
      // business: it simply doesn't own cwd.
      try {
        const loaded = { root: dir, file, config: await loadValid(file) };

        return ownsPath(loaded, cwd) ? loaded : undefined;
      } catch {
        return undefined;
      }
    }

    if (!boundary && existsSync(join(dir, 'package.json'))) boundary = dir;

    if (dirname(dir) === dir) return undefined;
  }
}

/** Does a monorepo config list a project whose folder contains `path`? */
function ownsPath({ root, config }: { root: string; config: BunavelConfig }, path: string) {
  return Object.values(config.projects ?? {}).some((p) =>
    contains(join(root, p.root), resolve(path)),
  );
}

function nearestPackageRoot(cwd: string): string {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.json'))) return dir;

    if (dirname(dir) === dir) return resolve(cwd);
  }
}

/** The config file `findConfig` would use from `cwd`, for tools and tests. */
export async function findConfigFile(cwd: string): Promise<string | undefined> {
  return (await findConfig(cwd))?.file;
}

/**
 * Finds and validates the config. Without a config file, the workspace is the nearest folder
 * with a package.json and every option takes its default (a standard-mode `src/main.ts` app).
 */
export async function loadConfig(
  cwd: string,
  explicit?: string,
  { quiet = false } = {},
): Promise<LoadedConfig> {
  if (explicit) {
    const file = resolve(cwd, explicit);

    if (!existsSync(file)) throw new CliError(`Config file ${explicit} not found.`);

    return { root: dirname(file), file, config: await loadValid(file) };
  }

  const loaded = await findConfig(cwd);

  if (!loaded) return { root: nearestPackageRoot(cwd), config: {} };

  if (!quiet && loaded.root !== resolve(cwd)) {
    log.info(c.dim(`Using config ${relative(cwd, loaded.file!) || loaded.file}`));
  }

  return loaded;
}
