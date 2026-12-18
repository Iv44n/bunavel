import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Bun picks the `.env.<mode>` files from BUN_ENV, falling back to NODE_ENV. */
const MODE_VARS = ['BUN_ENV', 'NODE_ENV'] as const;
const PROBE_TIMEOUT_MS = 5000;

/** The `.env` files Bun loads by default in `dir`, lowest precedence first (Bun's own order). */
export function defaultEnvFiles(
  dir: string,
  mode = process.env.BUN_ENV ?? process.env.NODE_ENV,
): string[] {
  const m = mode === 'production' || mode === 'test' ? mode : 'development';
  const names = ['.env', `.env.${m}`, ...(m === 'test' ? [] : ['.env.local'])];

  names.push(`.env.${m}.local`);

  return names.map((n) => join(dir, n)).filter((f) => existsSync(f));
}

/** Whether `dir` has any file Bun could load by default, in any mode. */
function hasDefaultEnvFiles(dir: string): boolean {
  return ['development', 'production', 'test'].some((m) => defaultEnvFiles(dir, m).length > 0);
}

type ModeVar = (typeof MODE_VARS)[number];
type Mode = Partial<Record<ModeVar, string>>;

/**
 * Runs `fn` with the path of an empty bunfig in a private temp dir, removed afterwards.
 * Returns undefined if anything throws (no writable temp dir, a spawn that can't start).
 */
function withEmptyBunfig<T>(
  fn: (config: string) => T | undefined,
  tempRoot: string = tmpdir(),
): T | undefined {
  let dir: string | undefined;

  try {
    dir = mkdtempSync(join(tempRoot, 'bunavel-env-'));

    const config = join(dir, 'bunfig.toml');

    writeFileSync(config, '');

    return fn(config);
  } catch {
    return undefined;
  } finally {
    try {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    } catch {
      // A leftover empty temp dir is harmless.
    }
  }
}

/**
 * What Bun loads from the default `.env` files in `dir`, asked of Bun itself: a `bun` child
 * started there with only `mode` in its environment prints its environment. It runs with an
 * empty bunfig (no preloads) and a timeout. Returns undefined if the child fails.
 */
export function bunDotenv(dir: string, mode: Mode = {}): Record<string, string> | undefined {
  return withEmptyBunfig((config) => probe(dir, mode, config));
}

function probe(dir: string, mode: Mode, config: string): Record<string, string> | undefined {
  // Windows processes need SystemRoot to start; it is passed through and not reported.
  const base: Record<string, string> =
    process.platform === 'win32' && process.env.SystemRoot !== undefined
      ? { SystemRoot: process.env.SystemRoot }
      : {};
  const r = Bun.spawnSync(
    [
      process.execPath,
      `--config=${config}`,
      '-e',
      'process.stdout.write(JSON.stringify(process.env))',
    ],
    {
      cwd: dir,
      env: { ...base, ...mode },
      stdin: 'ignore',
      stderr: 'ignore',
      timeout: PROBE_TIMEOUT_MS,
    },
  );

  if (!r.success) return undefined;

  try {
    const loaded = JSON.parse(r.stdout.toString()) as Record<string, string>;

    for (const k of [...Object.keys(base), ...Object.keys(mode)]) delete loaded[k];

    return loaded;
  } catch {
    return undefined;
  }
}

/** Every subset of `items`, smallest first. */
function subsets<T>(items: readonly T[]): T[][] {
  const all: T[][] = [[]];

  for (const item of items) {
    const count = all.length;

    for (let i = 0; i < count; i++) all.push([...all[i]!, item]);
  }

  return all.sort((a, b) => a.length - b.length);
}

/**
 * Which variables of a process with environment `env` Bun loaded from `dir`'s default files.
 *
 * Bun picks the mode files from BUN_ENV/NODE_ENV before `.env` loads, and a file never
 * overwrites a shell variable, so whether each mode variable in `env` came from the shell or
 * from a file decides which files were read. Each split is probed. A split is consistent when
 * every mode variable it attributes to the files is loaded by them with exactly the value in
 * `env` (a differing ordinary value is a shell override, never evidence against it). Ordinary
 * variables matching any consistent split are stripped; mode variables follow the consistent
 * split that assumes the fewest shell variables, so, like any other variable, a mode value
 * the files also load is stripped.
 */
function dotenvKeys(
  dir: string,
  env: NodeJS.ProcessEnv,
  tempRoot?: string,
): Set<string> | undefined {
  const present = MODE_VARS.filter((k) => env[k] !== undefined);
  const isMode = (k: string) => (MODE_VARS as readonly string[]).includes(k);

  return withEmptyBunfig((config) => {
    const strip = new Set<string>();
    let fewest: ModeVar[] | undefined;

    for (const shell of subsets(present)) {
      const mode: Mode = {};

      for (const k of shell) mode[k] = env[k];

      const loaded = probe(dir, mode, config);

      if (loaded === undefined) return undefined;

      if (present.some((k) => !shell.includes(k) && loaded[k] !== env[k])) continue;

      // subsets() is smallest first, so the first consistent split assumes the fewest.
      fewest ??= shell;

      for (const [k, v] of Object.entries(loaded)) if (!isMode(k) && env[k] === v) strip.add(k);
    }

    // The split with every present mode variable as the shell's is always consistent.
    const shellMode = fewest ?? present;

    for (const k of present) if (!shellMode.includes(k)) strip.add(k);

    return strip;
  }, tempRoot);
}

/**
 * The environment for the app's `bun` process. The child loads its own env files: the defaults
 * in its folder, or exactly the `--env-file`s given (which replace the defaults).
 *
 * The bins run as `bun --no-env-file` (their shebang, honoured by the .bin link, `bunx` and
 * `bun run`), so normally this process loaded nothing and its environment passes on untouched.
 * Started as `bun path/to/bin.ts`, Bun did load `.env` into it; then variables whose value is
 * exactly what Bun loads from the default files in `dir` are left out, so they can't beat
 * `--env-file`. A value that differs (a shell variable, or a `${VAR}` that resolved against the
 * shell) stays. A shell variable whose value equals what the files load (mode variables
 * included) can't be told apart from a loaded one, so it is left out too; the child still gets
 * it from those files unless `--env-file` replaces them.
 */
export function childEnv(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  execArgv: string[] = process.execArgv,
  warn: (text: string) => void = () => {},
  tempRoot?: string,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [k, v] of Object.entries(env)) if (v !== undefined) result[k] = v;

  if (execArgv.includes('--no-env-file') || !hasDefaultEnvFiles(dir)) return result;

  const fromDotenv = dotenvKeys(dir, env, tempRoot);

  if (fromDotenv === undefined) {
    warn(
      "Couldn't ask Bun which values it loads from .env; they are passed on and may override --env-file. Run the bin through its shebang (bunavel start) to avoid this.",
    );

    return result;
  }

  for (const key of fromDotenv) delete result[key];

  return result;
}
