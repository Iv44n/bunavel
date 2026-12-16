/** `<bun> build --help`: its exit code and stdout. */
export type BuildHelp = (bun: string) => { exitCode: number | null; stdout: string };

/**
 * Runs `<bun> build --help` without colour. Bun colours its help even into a pipe when
 * `FORCE_COLOR` is set (CI, Laravel Cloud's build), and `FORCE_COLOR` wins over `NO_COLOR`.
 */
export const buildHelp: BuildHelp = (bun) => {
  const help = Bun.spawnSync([bun, 'build', '--help'], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });

  return { exitCode: help.exitCode, stdout: help.stdout.toString() };
};

/**
 * Whether `bun build --help` text lists the `--aot` flag: a line that starts with it, or with a
 * short alias before it (`-x, --aot`), once colour is stripped. A mention in another flag's
 * description, or `--aot-harden`, doesn't count.
 */
export const helpListsAot = (help: string): boolean =>
  /^\s+(?:-\w,\s+)?--aot\s/m.test(Bun.stripANSI(help));

const checked = new Map<string, boolean>();

/**
 * Whether the Bun at `bun` can compile ahead of time. A Bun without it ignores `compile.aot` and
 * quietly builds a JIT executable, so this asks the binary itself: its `build --help` lists
 * `--aot` only when it has the compiler. About 5 ms, once per binary (a `help` passed in, as
 * tests do, isn't cached).
 */
export function bunSupportsAot(bun: string = process.execPath, help?: BuildHelp): boolean {
  let ok = help ? undefined : checked.get(bun);

  if (ok === undefined) {
    try {
      const out = (help ?? buildHelp)(bun);

      ok = out.exitCode === 0 && helpListsAot(out.stdout);
    } catch {
      ok = false;
    }

    if (!help) checked.set(bun, ok);
  }

  return ok;
}

/**
 * The Bun that launched this CLI with `bun x` or `bun run`, when it isn't the one running it.
 * The bin's shebang (`#!/usr/bin/env -S bun ...`) starts the `bun` on PATH, so `bun-canary x
 * bunavel` runs the CLI on the stable Bun; the launcher still shows in its user agent
 * (`npm_config_user_agent: bun/<version> ...`) and, from most shells, in `_` (its path), kept
 * only when it names a Bun binary (`bun`, `bun.exe`, `bun-*`; not `bunx`).
 */
export function launcherBun(
  env: Record<string, string | undefined> = process.env,
): { version: string; path: string | undefined } | undefined {
  const version = /^bun\/(\S+)/.exec(env['npm_config_user_agent'] ?? '')?.[1];

  if (!version || version === Bun.version) return undefined;

  const shell = env['_'];
  const name = shell?.split(/[/\\]/).pop() ?? '';
  const path = /^(bun|bun\.exe|bun-.+)$/.test(name) ? shell : undefined;

  return { version, path };
}
