import { InjectionToken } from '@bunavel/core';
import type { InngestModuleOptions } from './interfaces/inngest-module-options.interface';

export const INNGEST_OPTIONS = new InjectionToken<InngestModuleOptions>('INNGEST_OPTIONS');

export const FUNCTIONS = Symbol.for('bunavel:inngest-functions');

/** setTimeout clamps delays above this (and Infinity) to ~1 ms. */
export const MAX_TIMER_MS = 2 ** 31 - 1;
