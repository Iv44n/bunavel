import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { LoadedConfig } from '../interfaces/config.interface';
import { CliError } from './logger';

/**
 * Absolute env files: `--env-file` relative to where the command runs, `start.envFile` relative to
 * the config. Each must exist, since Bun would skip a missing one silently.
 */
export function envFiles(flag: string[] | undefined, cwd: string, loaded: LoadedConfig) {
  const files = flag
    ? flag.map((f) => resolve(cwd, f))
    : loaded.config.start?.envFile?.map((f) => resolve(loaded.root, f));
  const missing = files?.filter((f) => !existsSync(f)) ?? [];

  if (missing.length) {
    throw new CliError(`Env file not found: ${missing.map((f) => relative(cwd, f)).join(', ')}`);
  }

  return files;
}
