import { InjectionToken } from '@bunavel/core';
import type { ResolvedThrottlerOptions } from './interfaces/throttler-module-options.interface';
import type { SkipLevel } from './throttler.types';

export const THROTTLER_OPTIONS = new InjectionToken<ResolvedThrottlerOptions>('THROTTLER_OPTIONS');

/** @internal Metadata keys, one per throttler name, so class and method overrides merge by name. */
export const throttleKey = (name: string): symbol => Symbol.for(`bunavel:throttle:limit:${name}`);
/** @internal Skip of one named throttler, per level. */
export const skipKey = (name: string, level: SkipLevel): symbol =>
  Symbol.for(`bunavel:throttle:skip:${level}:${name}`);
/** @internal Skip of every throttler, per level. */
export const skipAllKey = (level: SkipLevel): symbol =>
  Symbol.for(`bunavel:throttle:skip-all:${level}`);
