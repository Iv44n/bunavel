import { join, resolve } from 'node:path';
import type { BuildConfig as BunBuildConfig } from 'bun';
import { BUILD_TARGET, BUILD_TARGET_EXAMPLES, DEFAULT_OUTDIR } from '../cli.constants';
import type { BuildFlags, LoadedConfig, ResolvedProject } from '../interfaces/config.interface';
import { aotCompileFields, checkAotOptions, type AotCompileOptions } from './aot';
import { lazyPeersPlugin } from './externals';
import { CliError } from './logger';

/** Options that only mean something with `aot`. */
const AOT_ONLY = ['aotHarden', 'aotOrder', 'aotRecordOrder', 'explain'] as const;

export interface BuildPlan {
  /** What goes to `Bun.build()`. */
  options: BunBuildConfig;
  /** Absolute output: the folder, or the executable with `compile`. */
  output: string;
  /** The absolute output folder (where `assets` are copied). */
  outdir: string;
  /** Filled during the build: optional peers left external because they don't resolve. */
  externalized: Set<string>;
  /** The merged options: config, then flags. */
  merged: BuildFlags;
}

/**
 * Turns flags and config into `Bun.build()` options:
 * - always `target: 'bun'` and ESM, so the entry file's top-level `await` works and Bun's own
 *   APIs stay native;
 * - `minify` keeps names (`keepNames`): DI errors, `@Scheduled` keys and resilience state use
 *   class names, which identifier minification would otherwise mangle;
 * - a production build (`process.env.NODE_ENV` is `'production'`) unless `development`;
 * - `bytecode` needs `compile`, because Bun only precompiles ESM inside an executable;
 * - `aot` (experimental) implies `compile` and adds `compile.aot`; see `checkAotOptions` for what
 *   it can't be combined with;
 * - optional peers that don't resolve stay external (see `lazyPeersPlugin`).
 */
export function buildPlan(
  loaded: LoadedConfig,
  project: ResolvedProject,
  entry: string,
  flags: BuildFlags,
): BuildPlan {
  const o: BuildFlags = { ...project.build, ...stripUndefined(flags) };

  // AOT off (`--no-aot`, a project's `aot: false`, or never turned on): the config's AOT-only
  // options wait for a run with --aot. Only those passed as flags are refused.
  if (!o.aot) {
    for (const key of AOT_ONLY) if (flags[key] === undefined) delete o[key];
  }

  // An executable can't be turned off under --aot, whichever of the two the config set.
  if (o.aot && o.compile === false) {
    throw new CliError(
      `--aot builds an executable, but ${flags.compile === false ? '--no-compile' : 'the config sets compile: false'} turns that off. ` +
        `Leave out ${flags.compile === false ? '--no-compile' : 'compile: false'}, or build without --aot (--no-aot).`,
    );
  }

  const compile = Boolean(o.compile || o.aot);

  if (!o.aot && flags.trim === undefined && !compile) delete o.trim;

  const target = o.target ?? 'bun';

  if (!BUILD_TARGET.test(target)) {
    throw new CliError(
      `--target must be "bun" or a compile target (got "${target}"): ${BUILD_TARGET_EXAMPLES}.`,
    );
  }

  checkAotOptions(o, target);

  if (target !== 'bun' && !compile) {
    throw new CliError(`--target ${target} cross-compiles an executable: add --compile.`);
  }

  if (o.trim && !compile) throw new CliError('--trim needs --compile (or --aot).');

  if (o.bytecode && !compile) {
    throw new CliError(
      '--bytecode needs --compile: Bun precompiles ESM only inside an executable, and the entry ' +
        "file's top-level await rules out CommonJS. Use: bunavel build --compile --bytecode",
    );
  }

  const monorepo = Boolean(loaded.config.projects);
  // Absolute already for --outdir (resolved against the cwd); config values are root-relative.
  const outdir = resolve(
    loaded.root,
    o.outdir ?? (monorepo ? join(DEFAULT_OUTDIR, 'apps', project.name) : DEFAULT_OUTDIR),
  );
  const { plugin, externalized } = lazyPeersPlugin(loaded.root);
  const sourcemap = o.sourcemap ?? 'none';
  const options: BunBuildConfig = {
    entrypoints: [entry],
    target: 'bun',
    format: 'esm',
    minify: o.minify
      ? { whitespace: true, syntax: true, identifiers: true, keepNames: true }
      : false,
    sourcemap,
    external: o.external ?? [],
    plugins: [plugin],
    define: o.define,
    root: project.sourceRoot,
    throw: false,
  };

  // Bun builds for production by default, whatever NODE_ENV is.
  if (o.development) options.development = true;

  let output = outdir;

  if (compile) {
    // A Windows executable: cross-compiled, or built on Windows for the host (target 'bun').
    const windows =
      target.includes('windows') || (target === 'bun' && process.platform === 'win32');

    output = join(outdir, windows ? `${project.name}.exe` : project.name);
    const aotOrder = (o.aotOrder ?? []).map((p) => resolve(loaded.root, p));
    const settings: AotCompileOptions = {
      ...(target === 'bun' ? {} : { target: target as Bun.Build.CompileTarget }),
      outfile: output,
      // Every executable reads `.env` and `bunfig.toml` from its working directory, as `bun run`
      // does, unless the config turns that off: Bun turns both off by default with AOT (and
      // `bunfig.toml` with `trim`).
      autoloadDotenv: o.autoloadDotenv ?? true,
      autoloadBunfig: o.autoloadBunfig ?? true,
      ...aotCompileFields(o, aotOrder),
    };

    options.compile = settings;

    if (o.bytecode) options.bytecode = true;
  } else {
    options.outdir = outdir;
  }

  return { options, output, outdir, externalized, merged: o };
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
