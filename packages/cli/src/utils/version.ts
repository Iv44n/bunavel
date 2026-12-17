import { dirname } from 'node:path';
import { findPackage, readPackageJson } from './packages';

/**
 * The package the CLI ships in, by the nearest package.json above it: `@bunavel/cli` in the
 * repo, `bunavel` once published (the CLI's sources ship inside it).
 */
export function cliPackage(): { name: string; version: string } {
  for (let dir = import.meta.dir; dirname(dir) !== dir; dir = dirname(dir)) {
    const json = readPackageJson(dir);

    if (json?.name) return { name: json.name, version: json.version ?? '0.0.0' };
  }

  return { name: 'bunavel', version: '0.0.0' };
}

/** The CLI's own package.json version. */
export function cliVersion(): string {
  return cliPackage().version;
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
