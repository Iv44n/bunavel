import { join } from 'node:path';
import { findPackage, readPackageJson } from './packages';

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
