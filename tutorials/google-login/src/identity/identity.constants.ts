import { InjectionToken } from 'bunavel';
import type { BetterAuth } from './better-auth';

/** The Better Auth instance, typed with its plugins' endpoints. */
export const BETTER_AUTH = new InjectionToken<BetterAuth>('BETTER_AUTH');
