import type { DrizzleFactoryOptions } from './drizzle-async-options.interface';

/** For `forRootAsync({ useClass })` and `{ useExisting }`. */
export interface DrizzleOptionsFactory {
  /** `name` is the database's (`'default'` when none is given), as in Nest. */
  createDrizzleOptions(name?: string): DrizzleFactoryOptions | Promise<DrizzleFactoryOptions>;
}
