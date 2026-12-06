import type { Class, DynamicModule } from '@bunavel/core';

/** A module to replace: by reference, so pass the same object (or class) the app imports. */
export type ModuleKey = Class | DynamicModule | Promise<DynamicModule>;
