import type { BuildFlags } from '../interfaces/config.interface';
import { CliError } from './logger';

/** The first Bun with ahead-of-time compilation (`bun compile`, `compile.aot` in `Bun.build`). */
export const AOT_MIN_BUN = '1.4.6-canary.1';

/** What `--aot-harden` takes. */
export const AOT_HARDEN = ['proof-checks', 'ignore-told-ranges'] as const;
export type AotHarden = (typeof AOT_HARDEN)[number];

/** The reports `--explain` prints (`compile.aotExplain` in Bun.build). */
export const EXPLAIN_KINDS = [
  'text',
  'json',
  'guards',
  'guards-json',
  'trim',
  'allocations',
] as const;
export type ExplainKind = (typeof EXPLAIN_KINDS)[number];

/** The reports that are JSON: written alone to stdout, so they can be piped. */
export const isJsonExplain = (kind: ExplainKind | undefined): boolean =>
  kind === 'json' || kind === 'guards-json';

/** `compile` as Bun builds with ahead-of-time compilation take it (not in bun-types 1.4.5 yet). */
export type AotCompileOptions = Bun.CompileBuildOptions & {
  aot?: boolean;
  aotHarden?: AotHarden[];
  aotOrder?: string[];
  aotRecordOrder?: boolean;
  /** The report Bun adds to the build's logs (level 'verbose'), one message per entry. */
  aotExplain?: ExplainKind;
  trim?: boolean;
};

const checked = new Map<string, boolean>();

/**
 * Whether the Bun at `bun` can compile ahead of time. A Bun without it ignores `compile.aot` and
 * quietly builds a JIT executable, so this asks the binary itself: its `build --help` lists
 * `--aot` only when it has the compiler. About 5 ms, once per binary.
 */
export function bunSupportsAot(bun: string = process.execPath): boolean {
  let ok = checked.get(bun);

  if (ok === undefined) {
    try {
      const help = Bun.spawnSync([bun, 'build', '--help'], { stdout: 'pipe', stderr: 'pipe' });

      ok = help.exitCode === 0 && /\s--aot\s/.test(help.stdout.toString());
    } catch {
      ok = false;
    }

    checked.set(bun, ok);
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

/** `path` as a shell word: single-quoted unless it is plain. */
const shellWord = (path: string) =>
  /^[\w./:\\-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;

/**
 * Throws a `CliError` when this Bun can't compile ahead of time, naming it and the command that
 * runs the CLI on a canary installed next to it (`x --bun`, or the shebang picks the PATH Bun).
 */
export function requireAot(
  flag: string,
  bun: string = process.execPath,
  env: Record<string, string | undefined> = process.env,
): void {
  if (bunSupportsAot(bun)) return;

  const command = (b: string) =>
    `${b} x --bun bunavel build ${flag === '--trim' ? '--compile --trim' : flag}`;
  const launcher = launcherBun(env);
  // The launcher's path is named only once it's checked to have the compiler.
  const named = launcher?.path && bunSupportsAot(launcher.path) ? launcher.path : undefined;
  const how = launcher
    ? `You started bunavel with Bun ${launcher.version}, but the bin's shebang ` +
      '(#!/usr/bin/env -S bun ...) ran the bun on your PATH. Add --bun so that Bun runs the ' +
      `CLI: ${command(named ? shellWord(named) : '<that-bun>')}.`
    : 'No need to upgrade: run a canary next to this Bun, with --bun so that it runs the CLI ' +
      `too: ${command('<canary-bun>')}.`;

  throw new CliError(
    `${flag} needs a Bun that compiles ahead of time, and this one (${Bun.version}, ${bun}) ` +
      `doesn't. It's experimental and, for now, only in canary builds: Bun ${AOT_MIN_BUN} or ` +
      `later. ${how} Without ${flag}, --compile builds a JIT executable.`,
  );
}

/** `bun-<os>-<arch>` of this machine, the only compile target an AOT build can have. */
export function hostTarget(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform;

  return `bun-${os}-${process.arch}`;
}

let hostMusl: boolean | undefined;

/**
 * Whether the running Bun is a musl build (Alpine). Asked of the binary itself: its process
 * report names the glibc it runs on (`header.glibcVersionRuntime`), and a musl build has none.
 * A file on disk (`/lib/ld-musl-*`) would also be there on a glibc host with musl tools.
 */
export function hostIsMusl(): boolean {
  if (process.platform !== 'linux') return false;

  if (hostMusl === undefined) {
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } };

    hostMusl = report?.header?.glibcVersionRuntime === undefined;
  }

  return hostMusl;
}

/**
 * Whether `target` names this machine: `bun`, or `bun-<os>-<arch>` of this machine with any
 * CPU variant (`-baseline`, `-modern`) and, on Linux, the libc it runs (`-musl` only on musl,
 * `-glibc` only off it).
 */
export function isHostTarget(target: string, musl = hostIsMusl()): boolean {
  if (target === 'bun') return true;

  const m = /^(bun-[a-z]+-[a-z0-9]+)(?:-(?:baseline|modern))?(?:-(glibc|musl))?$/.exec(target);

  if (!m || m[1] !== hostTarget()) return false;

  if (m[2] === 'musl') return musl;

  if (m[2] === 'glibc') return !musl;

  return true;
}

/**
 * The combinations an ahead-of-time build can't do, refused before Bun is asked: it builds only
 * for the machine it runs on, it compiles to machine code instead of bytecode, and the AOT-only
 * options need `aot`. Macros are refused by Bun itself (TS100053), see `aotFailureHint`.
 */
export function checkAotOptions(o: BuildFlags, target: string): void {
  const aotOnly = (
    [
      ['aotHarden', '--aot-harden'],
      ['aotOrder', '--aot-order'],
      ['aotRecordOrder', '--aot-record-order'],
      ['explain', '--explain'],
    ] as const
  ).filter(([key]) => {
    const v = o[key];

    return Array.isArray(v) ? v.length > 0 : Boolean(v);
  });

  if (!o.aot) {
    if (aotOnly.length)
      throw new CliError(`${aotOnly.map(([, f]) => f).join(', ')} only applies with --aot.`);

    return;
  }

  if (o.bytecode) {
    throw new CliError(
      "--aot and --bytecode don't combine: --aot compiles to machine code, --bytecode keeps " +
        'JavaScript and caches its bytecode. Pick one (--no-bytecode if the config sets it).',
    );
  }

  if (!isHostTarget(target)) {
    throw new CliError(
      `--aot builds only for the machine it runs on (${hostTarget()}), not ${target}. ` +
        'Build on the target platform (in CI or a container), or leave out --aot to cross-compile.',
    );
  }

  for (const h of o.aotHarden ?? []) {
    if (!(AOT_HARDEN as readonly string[]).includes(h))
      throw new CliError(`--aot-harden takes ${AOT_HARDEN.join(', ')} (got "${h}").`);
  }
}

/** The `compile` fields an AOT or trimmed build adds. */
export function aotCompileFields(o: BuildFlags, aotOrder: string[]): Partial<AotCompileOptions> {
  const out: Partial<AotCompileOptions> = {};

  if (o.aot) out.aot = true;

  if (o.aotHarden?.length) out.aotHarden = o.aotHarden;

  if (aotOrder.length) out.aotOrder = aotOrder;

  if (o.aotRecordOrder) out.aotRecordOrder = true;

  if (o.aot && o.explain) out.aotExplain = o.explain;

  if (o.trim) out.trim = true;

  return out;
}

/** A clearer line for build errors that mean "AOT can't do this". */
export function aotFailureHint(logs: string[]): string | undefined {
  if (logs.some((l) => l.includes('TS100053')))
    return '--aot doesn\'t run macros (TS100053). Remove the `with { type: "macro" }` import, or leave out --aot.';

  return undefined;
}

/**
 * The explain report out of a build's logs: Bun adds it (with `compile.aotExplain`) as
 * messages of level 'verbose', from the very build that made the executable, so it describes
 * exactly that program (its plugins and externals included). The other messages stay logs.
 */
export function splitExplain<L extends { level: string; message: string; position?: unknown }>(
  logs: readonly L[],
  kind: ExplainKind,
): { report: string[]; logs: L[] } {
  const report: string[] = [];
  const rest: L[] = [];

  for (const l of logs) {
    if (l.level === 'verbose') report.push(l.message);
    // The compiler's own notes on slow code (a regular expression built at run time) belong
    // to a text report; a JSON one stays only JSON on stdout, so they stay logs (stderr).
    else if (!isJsonExplain(kind) && l.message.startsWith('TS100058')) report.push(note(l));
    else rest.push(l);
  }

  return { report, logs: rest };
}

/** `note: <message> (<file>:<line>:<column>)`, as the report words its own lines. */
function note(l: { message: string; position?: unknown }): string {
  const at = l.position as { file?: string; line?: number; column?: number } | null | undefined;
  const where = at?.file ? ` (${at.file}:${at.line}:${at.column})` : '';

  return `note: ${l.message}${where}`;
}

/**
 * One JSON report line, with the app it is about (`"app"` first): `--all` builds several apps,
 * and their lines share stdout.
 */
export function attributed(line: string, app: string): string {
  try {
    const value: unknown = JSON.parse(line);

    if (value && typeof value === 'object' && !Array.isArray(value))
      return JSON.stringify({ app, ...value });
  } catch {}

  return JSON.stringify({ app, line });
}
