import { arch, platform, release } from 'node:os';
import { dirname, join } from 'node:path';
import { findConfigFile } from '../config/load-config';
import type { Command } from '../interfaces/command.interface';
import { c, log } from '../utils/logger';
import { bunavelPackages, findPackage, readPackageJson } from '../utils/packages';

/** The CLI's own package.json version. */
export function cliVersion(): string {
  return readPackageJson(join(import.meta.dir, '..', '..'))?.version ?? '0.0.0';
}

let frameworkOverride: string | undefined;

/** Set by the `bunavel` package's bin, which knows its own version. */
export function setFrameworkVersion(version: string | undefined): void {
  frameworkOverride = version;
}

/**
 * The version of the `bunavel` package, which `new` writes into package.json: the one whose bin
 * is running, else the one this CLI resolves, else (the CLI on its own) the CLI's version.
 */
export function frameworkVersion(): string {
  return frameworkOverride ?? findPackage('bunavel', import.meta.dir)?.version ?? cliVersion();
}

export const infoCommand: Command = {
  name: 'info',
  aliases: ['i'],
  summary: 'Show Bun, OS and bunavel package versions',
  usage: 'bunavel info',
  options: {},
  async run({ cwd }) {
    let config: string | undefined;
    try {
      config = await findConfigFile(cwd);
    } catch (error) {
      log.warn((error as Error).message);
    }
    const root = config ? dirname(config) : cwd;
    const row = (label: string, value: string) => log.info(`  ${label.padEnd(22)}${value}`);
    log.info(c.bold('System'));
    row('OS', `${platform()} ${release()} (${arch()})`);
    row('Bun', `${Bun.version} (${Bun.revision.slice(0, 8)})`);
    log.info(c.bold('\nbunavel CLI'));
    row('@bunavel/cli', cliVersion());
    row('config', config ?? c.dim('none (defaults)'));
    log.info(c.bold('\nbunavel packages'));
    const packages = bunavelPackages(root);
    if (packages.length === 0) row(c.dim('none installed'), c.dim(`in ${root}`));
    for (const pkg of packages) row(pkg.name, pkg.version);
    return 0;
  },
};
