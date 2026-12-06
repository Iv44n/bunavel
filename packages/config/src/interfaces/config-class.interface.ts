import type { StandardSchemaV1 } from '@bunavel/core';
import type { Env } from '../config.types';

/**
 * A config class: an injection token whose instance type is the schema's
 * parsed output. `class AppConfig extends defineConfig(EnvSchema) {}`.
 */
export interface ConfigClass<T extends object = object> {
  new (): Readonly<T>;
  readonly schema: StandardSchemaV1;
  readonly namespace: string | undefined;
  readonly select: ((env: Env) => unknown) | undefined;
}
