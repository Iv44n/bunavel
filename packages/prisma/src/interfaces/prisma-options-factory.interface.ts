import type { PrismaFactoryOptions } from './prisma-async-options.interface';

/** For `forRootAsync({ useClass })` and `{ useExisting }`. */
export interface PrismaOptionsFactory {
  /** `name` is the client's (`'default'` when none is given). */
  createPrismaOptions(name?: string): PrismaFactoryOptions | Promise<PrismaFactoryOptions>;
}
