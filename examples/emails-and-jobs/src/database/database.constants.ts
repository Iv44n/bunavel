import { InjectionToken } from 'bunavel';

/** The SQLite file, or `:memory:`. */
export const DATABASE_PATH = new InjectionToken<string>('DATABASE_PATH');
