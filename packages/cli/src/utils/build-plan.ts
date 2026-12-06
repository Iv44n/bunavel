import { join, resolve } from 'node:path';
import type { BuildConfig as BunBuildConfig } from 'bun';
import { BUILD_TARGET, BUILD_TARGET_EXAMPLES, DEFAULT_OUTDIR } from '../cli.constants';
import type { BuildConfig, LoadedConfig, ResolvedProject } from '../interfaces/config.interface';
import { lazyPeersPlugin } from './externals';
import { CliError } from './logger';

export interface BuildPlan {
  /** What goes to `Bun.build()`. */
  options: BunBuildConfig;
  /** Absolute output: the folder, or the executable with `compile`. */
  output: string;
  /** The absolute output folder (where `assets` are copied). */
  outdir: string;
  /** Filled during the build: optional peers left external because they don't resolve. */
  externalized: Set<string>;
}

/**
 * Turns flags and config into `Bun.build()` options:
 * - always `target: 'bun'` and ESM, so the entry file's top-level `await` works and Bun's own
 *   APIs stay native;
 * - `minify` keeps names (`keepNames`): DI errors, `@Scheduled` keys and resilience state use
 *   class names, which identifier minification would otherwise mangle;
 * - `bytecode` needs `compile`, because Bun only precompiles ESM inside an executable;
 * - optional peers that don't resolve stay external (see `lazyPeersPlugin`).
 */
export function buildPlan(
  loaded: LoadedConfig,
  project: ResolvedProject,
  entry: string,
  flags: BuildConfig,
): BuildPlan {
  const o: BuildConfig = { ...project.build, ...stripUndefined(flags) };
  const target = o.target ?? 'bun';
  if (!BUILD_TARGET.test(target)) {
    throw new CliError(
      `--target must be "bun" or a compile target (got "${target}"): ${BUILD_TARGET_EXAMPLES}.`,
    );
  }
  if (target !== 'bun' && !o.compile) {
    throw new CliError(`--target ${target} cross-compiles an executable: add --compile.`);
  }
  if (o.bytecode && !o.compile) {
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
  let output = outdir;
  if (o.compile) {
    output = join(outdir, target.includes('windows') ? `${project.name}.exe` : project.name);
    options.compile =
      target === 'bun'
        ? { outfile: output }
        : { target: target as Bun.Build.CompileTarget, outfile: output };
    if (o.bytecode) options.bytecode = true;
  } else {
    options.outdir = outdir;
  }
  return { options, output, outdir, externalized };
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
