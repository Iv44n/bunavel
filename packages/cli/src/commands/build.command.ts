import { rm } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { loadConfig } from '../config/load-config';
import { requireEntry, resolveProject } from '../config/resolve-project';
import type { Command } from '../interfaces/command.interface';
import type { BuildConfig, LoadedConfig } from '../interfaces/config.interface';
import { copyAssets } from '../utils/assets';
import { buildPlan } from '../utils/build-plan';
import { c, CliError, log } from '../utils/logger';

const SOURCEMAPS = ['none', 'linked', 'external', 'inline'] as const;

const kb = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;

async function buildOne(
  loaded: LoadedConfig,
  name: string | undefined,
  flags: BuildConfig,
): Promise<boolean> {
  const project = resolveProject(loaded, name);
  const entry = requireEntry(project, loaded);
  const plan = buildPlan(loaded, project, entry, flags);
  const rel = (p: string) => relative(loaded.root, p);
  // Stale chunks next to a fresh bundle confuse; only the default dist folder is cleaned, never
  // a folder the user named (it could hold anything).
  const defaultOutdir = (flags.outdir ?? project.build.outdir) === undefined;
  if (!plan.options.compile && defaultOutdir)
    await rm(plan.output, { recursive: true, force: true });
  const started = performance.now();
  let result: Awaited<ReturnType<typeof Bun.build>>;
  try {
    result = await Bun.build(plan.options);
  } catch (error) {
    throw new CliError(`Build of ${project.name} failed: ${(error as Error).message}`);
  }
  const ms = (performance.now() - started).toFixed(0);
  for (const message of result.logs) {
    (message.level === 'error' ? log.error : log.warn)(String(message));
  }
  if (!result.success) {
    log.error(`Build of ${project.name} failed.`);
    return false;
  }
  if (plan.options.compile)
    log.info(`  ${rel(plan.output)}  ${c.dim(kb(Bun.file(plan.output).size))}`);
  else for (const out of result.outputs) log.info(`  ${rel(out.path)}  ${c.dim(kb(out.size))}`);
  if (plan.externalized.size) {
    log.info(
      c.dim(
        `  left external (optional peers not installed, loaded only if used): ${[...plan.externalized].join(', ')}`,
      ),
    );
  }
  const assets = await copyAssets(project.root, project.build.assets ?? [], plan.outdir);
  if (assets.length)
    log.info(c.dim(`  copied ${assets.length} asset file(s) to ${rel(plan.outdir)}`));
  const how = plan.options.compile ? 'executable' : 'bundle';
  log.success(`Built ${project.name} (${how}) in ${ms} ms → ${rel(plan.output)}`);
  return true;
}

export const buildCommand: Command = {
  name: 'build',
  aliases: [],
  summary: 'Bundle an app for production with Bun.build (or compile a single executable)',
  usage: `bunavel build [project] [options]

      --compile        Produce a single executable (Bun runtime included)
      --minify         Minify (names are kept, for DI errors and decorator keys)
      --sourcemap[=t]  none | linked (bare flag) | external | inline
      --target <t>     bun (default), or with --compile a cross target: bun-linux-x64, bun-darwin-arm64...
      --outdir <dir>   Output folder (default dist, or dist/apps/<project> in a monorepo)
      --bytecode       Precompile to bytecode for faster startup (needs --compile)
      --all            Build every app of a monorepo
  -c, --config <f>     Config file`,
  options: {
    compile: { type: 'boolean' },
    minify: { type: 'boolean' },
    sourcemap: { type: 'string' },
    target: { type: 'string' },
    outdir: { type: 'string' },
    bytecode: { type: 'boolean' },
    all: { type: 'boolean' },
    config: { type: 'string', short: 'c' },
  },
  bareValues: { sourcemap: { value: 'linked', next: /^(none|linked|external|inline)$/ } },
  async run({ positionals, values, cwd }) {
    const loaded = await loadConfig(cwd, values.config as string | undefined);
    const sourcemap = values.sourcemap as BuildConfig['sourcemap'] | undefined;
    if (sourcemap !== undefined && !SOURCEMAPS.includes(sourcemap)) {
      throw new CliError(
        `--sourcemap must be one of ${SOURCEMAPS.join(', ')} (got "${sourcemap}").`,
      );
    }
    const flags: BuildConfig = {
      compile: values.compile as boolean | undefined,
      minify: values.minify as boolean | undefined,
      sourcemap,
      target: values.target as string | undefined,
      outdir: values.outdir ? resolve(cwd, values.outdir as string) : undefined,
      bytecode: values.bytecode as boolean | undefined,
    };
    const names = values.all
      ? Object.entries(loaded.config.projects ?? {})
          .filter(([, p]) => p.type === 'app')
          .map(([n]) => n)
      : [positionals[0]];
    if (values.all && names.length === 0)
      throw new CliError('--all builds the apps of a monorepo; this project has no projects map.');
    if (values.all && flags.outdir)
      throw new CliError('--outdir and --all would write every app to one folder.');
    let ok = true;
    for (const name of names) ok = (await buildOne(loaded, name, flags)) && ok;
    return ok ? 0 : 1;
  },
};
