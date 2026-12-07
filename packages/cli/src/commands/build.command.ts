import { rm } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { loadConfig } from '../config/load-config';
import { requireEntry, resolveProject } from '../config/resolve-project';
import type { Command } from '../interfaces/command.interface';
import { COMMAND_HEADERS } from './command.registry';
import type { BuildConfig, LoadedConfig } from '../interfaces/config.interface';
import { copyAssets } from '../utils/assets';
import { buildPlan } from '../utils/build-plan';
import { c, CliError, log } from '../utils/logger';

const SOURCEMAPS = ['none', 'linked', 'external', 'inline'] as const;

/** `--target` values offered by completion (any target Bun accepts works). */
const COMPLETION_TARGETS = [
  'bun',
  ...['linux-x64', 'linux-arm64', 'linux-x64-musl', 'linux-arm64-musl', 'darwin-x64'].map(
    (t) => `bun-${t}`,
  ),
  ...['darwin-arm64', 'windows-x64', 'windows-arm64'].map((t) => `bun-${t}`),
];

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
  ...COMMAND_HEADERS.build,
  description:
    'Bundle an app with Bun.build (target bun, ESM) into dist/, or dist/apps/<project> in a ' +
    'monorepo. --compile makes a single executable with the Bun runtime inside.',
  arguments: [
    {
      name: 'project',
      description: 'App to build, in a monorepo (default: defaultProject, or the only app)',
      complete: 'app',
    },
  ],
  options: {
    compile: { type: 'boolean', description: 'Produce a single executable (Bun runtime included)' },
    minify: {
      type: 'boolean',
      description: 'Minify (class names are kept, for DI errors and decorator keys)',
    },
    sourcemap: {
      type: 'string',
      valueName: 'type',
      description:
        'Source maps; a bare --sourcemap means linked. build.sourcemap in the config sets the default',
      choices: SOURCEMAPS,
      default: 'none',
    },
    target: {
      type: 'string',
      valueName: 'target',
      description:
        'bun, or with --compile a cross target: bun-<os>-<arch>[-baseline|-modern][-glibc|-musl]. ' +
        'build.target in the config sets the default',
      default: 'bun',
      complete: COMPLETION_TARGETS,
    },
    outdir: {
      type: 'string',
      valueName: 'dir',
      description:
        'Output folder, relative to the current folder (default: dist, or dist/apps/<project> in a monorepo)',
      complete: 'dir',
    },
    bytecode: {
      type: 'boolean',
      description: 'Precompile to bytecode for faster startup (needs --compile)',
    },
    all: { type: 'boolean', description: 'Build every app of a monorepo' },
    config: {
      type: 'string',
      short: 'c',
      valueName: 'file',
      description: 'Config file (default: bunavel.config.ts or bunavel.json, searched upward)',
      complete: 'file',
    },
  },
  examples: [
    { command: 'bunavel build --minify', description: 'A minified bundle in dist/' },
    {
      command: 'bunavel build --compile --minify --bytecode',
      description: 'The fastest-starting single executable',
    },
    {
      command: 'bunavel build --compile --target bun-linux-x64-musl',
      description: 'Cross-compile for Alpine Linux',
    },
    { command: 'bunavel build --all', description: 'Every app of a monorepo' },
  ],
  bareValues: { sourcemap: { value: 'linked', next: /^(none|linked|external|inline)$/ } },
  async run({ positionals, values, cwd }) {
    const loaded = await loadConfig(cwd, values.config as string | undefined);
    // parseArgs checked it against `choices`.
    const sourcemap = values.sourcemap as BuildConfig['sourcemap'] | undefined;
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
