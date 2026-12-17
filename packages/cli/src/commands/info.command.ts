import { arch, platform, release } from 'node:os';
import { dirname } from 'node:path';
import { findConfigFile } from '../config/load-config';
import type { Command } from '../interfaces/command.interface';
import { c, log } from '../utils/logger';
import { bunavelPackages } from '../utils/packages';
import { cliPackage } from '../utils/version';
import { COMMAND_HEADERS } from './command.registry';

export { cliVersion, frameworkVersion, setFrameworkVersion } from '../utils/version';

export const infoCommand: Command = {
  ...COMMAND_HEADERS.info,
  description:
    'Show the OS, the Bun version, the config file in use and the version of every bunavel ' +
    'package the project resolves. Paste it into bug reports.',
  options: {},
  async run({ cwd }) {
    let config: string | undefined;

    try {
      config = await findConfigFile(cwd);
    } catch (error) {
      log.warn((error as Error).message);
    }

    const root = config ? dirname(config) : cwd;
    const packages = bunavelPackages(root);
    // `@bunavel/cli` in the repo; `bunavel` once published, which carries the CLI.
    const cli = cliPackage();
    // The label column fits the longest name (`@bunavel/microservices`), plus two spaces.
    const width =
      Math.max(cli.name.length, 'config'.length, ...packages.map((p) => p.name.length)) + 2;
    const row = (label: string, value: string) => log.info(`  ${label.padEnd(width)}${value}`);

    log.info(c.bold('System'));
    row('OS', `${platform()} ${release()} (${arch()})`);
    row('Bun', `${Bun.version} (${Bun.revision.slice(0, 8)})`);
    log.info(c.bold('\nbunavel CLI'));
    row(cli.name, cli.version);
    row('config', config ?? c.dim('none (defaults)'));
    log.info(c.bold('\nbunavel packages'));

    if (packages.length === 0) row(c.dim('none installed'), c.dim(`in ${root}`));

    for (const pkg of packages) row(pkg.name, pkg.version);

    return 0;
  },
};
