import type { BunavelConfig } from '../interfaces/config.interface';

/**
 * Types `bunavel.config.ts`. It returns its argument; validation happens when the CLI loads it.
 *
 * ```ts
 * import { defineConfig } from 'bunavel/cli';
 * export default defineConfig({ sourceRoot: 'src', entryFile: 'main' });
 * ```
 */
export function defineConfig(config: BunavelConfig): BunavelConfig {
  return config;
}
