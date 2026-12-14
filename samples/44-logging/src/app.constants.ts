import { InjectionToken } from 'bunavel';

/** The database URL CatsService logs at startup (with its password redacted). */
export const DATABASE_URL = new InjectionToken<string>('DATABASE_URL');

/** The token AdminGuard expects in the x-admin-token header. */
export const ADMIN_TOKEN = new InjectionToken<string>('ADMIN_TOKEN');
