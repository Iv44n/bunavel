/** What a project in the `projects` map is: something to run, or code shared by apps. */
export type ProjectType = 'app' | 'library';

/** One entry of `projects` (monorepo mode). Paths are relative to the workspace root. */
export interface ProjectConfig {
  type: ProjectType;
  /** The project's folder: `apps/api`, `libs/shared`. */
  root: string;
  /** Where its code lives: `apps/api/src`. */
  sourceRoot: string;
  /** The file `start` runs and `build` bundles, without extension, relative to `sourceRoot`. Apps only. */
  entryFile?: string;
  /** Overrides the top-level `build` options for this project. */
  build?: BuildConfig;
}

/** Defaults for `bunavel build`. Flags given on the command line win. */
export interface BuildConfig {
  /**
   * Output directory, relative to the workspace root (`--outdir` is relative to where you run
   * the command). Default `dist` (`dist/apps/<name>` in monorepo mode).
   */
  outdir?: string;
  /**
   * Files or folders copied next to the output (globs allowed), relative to the project root,
   * keeping their relative paths: `['public', 'views/**\/*.hbs']`. An executable resolves
   * them from its own location: `join(dirname(process.execPath), 'public')`.
   */
  assets?: string[];
  minify?: boolean;
  /** `none` (default), `linked`, `external` or `inline`. */
  sourcemap?: 'none' | 'linked' | 'external' | 'inline';
  /** Precompile to bytecode. Needs `compile`, since the entry file uses top-level `await`. */
  bytecode?: boolean;
  /** Produce a single executable. */
  compile?: boolean;
  /**
   * Experimental: compile to machine code ahead of time (`bun compile`), which implies `compile`.
   * Builds only for this machine, and not together with `bytecode`.
   */
  aot?: boolean;
  /**
   * With `aot`: extra runtime checks against compiler bugs: `proof-checks`, `bounds-checks`
   * (`ignore-told-ranges`, an earlier name, is still accepted).
   */
  aotHarden?: ('proof-checks' | 'bounds-checks' | 'ignore-told-ranges')[];
  /**
   * With `aot`: order files written by runs of an `aotRecordOrder` build (`BUN_AOT_ORDER_OUT`),
   * most important first, relative to the workspace root. Lays the executable out for a faster
   * cold start.
   */
  aotOrder?: string[];
  /** With `aot`: an executable that records an order file when run with `BUN_AOT_ORDER_OUT` (Linux). */
  aotRecordOrder?: boolean;
  /** Leave out the Bun and Node.js APIs the app never calls. Needs `compile` and a Bun with `aot`. */
  trim?: boolean;
  /** `bun`, or a cross-compile target such as `bun-linux-x64` (with `compile`). */
  target?: string;
  /** Imports left out of the bundle, resolved at runtime. Unresolvable optional peers are added. */
  external?: string[];
  /** Build-time constants, as in `Bun.build({ define })`. */
  define?: Record<string, string>;
  /**
   * Build for development: `process.env.NODE_ENV` is `'development'` in the output, and
   * packages ship their development builds. Default false: the output is a production build
   * (`process.env.NODE_ENV` is `'production'`), whatever `NODE_ENV` is when you build.
   */
  development?: boolean;
  /** With `compile`: the executable loads `.env` from its working directory. Default true. */
  autoloadDotenv?: boolean;
  /** With `compile`: the executable loads `bunfig.toml` from its working directory. Default true. */
  autoloadBunfig?: boolean;
}

/** `bunavel build`'s flags: the config's options, plus those that only make sense per run. */
export interface BuildFlags extends BuildConfig {
  /** With `aot`: print the compiler's report on the app (compile.aotExplain), from the build itself. */
  explain?:
    'text' | 'json' | 'guards' | 'guards-json' | 'trim' | 'allocations' | 'forms' | 'statistics';
}

/** Defaults for `bunavel start`. */
export interface StartConfig {
  /** `.env` files passed to `bun --env-file`. */
  envFile?: string[];
}

/** Defaults for `bunavel generate`. Flags win. */
export interface GenerateOptions {
  /** Write a `.spec.ts` next to each generated class. Default true. */
  spec?: boolean;
  /** Put generated files in the target folder instead of a folder of their own. Default false. */
  flat?: boolean;
}

/** The contents of `bunavel.config.ts` (`defineConfig({...})`) or `bunavel.json`. */
export interface BunavelConfig {
  $schema?: string;
  /** Standard mode: where the app's code lives. Default `src`. */
  sourceRoot?: string;
  /** Standard mode: the entry file, without extension, relative to `sourceRoot`. Default `main`. */
  entryFile?: string;
  /** True once `generate app` or `generate library` converted the project. */
  monorepo?: boolean;
  /** The project `start`, `build` and `generate` use when none is named. */
  defaultProject?: string;
  projects?: Record<string, ProjectConfig>;
  /** Package scope of generated libraries: `@app` gives `@app/<name>`. */
  libraryScope?: string;
  generateOptions?: GenerateOptions;
  build?: BuildConfig;
  start?: StartConfig;
}

/** A project after defaults are applied, as commands see it. */
export interface ResolvedProject {
  name: string;
  type: ProjectType;
  /** Absolute paths. */
  root: string;
  sourceRoot: string;
  /** Absolute path of the entry file (apps), with its extension. */
  entryPath?: string;
  build: BuildConfig;
}

/** The loaded configuration and where it came from. */
export interface LoadedConfig {
  /** The workspace root: the folder holding the config file (or package.json). */
  root: string;
  /** Absolute path of the config file, or undefined when defaults are used. */
  file?: string;
  config: BunavelConfig;
}
