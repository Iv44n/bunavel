import type { StandardSchemaV1 } from '@bunavel/core';
import type { Env, Out } from './config.types';
import type { ConfigClass } from './interfaces/config-class.interface';
import type { DefineConfigOptions } from './interfaces/define-config-options.interface';

export function defineConfig<S extends StandardSchemaV1>(
  schema: S,
  options: DefineConfigOptions = {},
): ConfigClass<Out<S>> {
  // Never instantiated: DI provides the validated, frozen object under this token.
  class Config {
    static readonly schema: StandardSchemaV1 = schema;
    static readonly namespace = options.namespace;
    static readonly select = options.select;
    constructor() {
      throw new Error(`${new.target.name} is a config token; inject it instead of constructing it`);
    }
  }

  return Config as unknown as ConfigClass<Out<S>>;
}

/** Shorthand for a namespaced config built from selected env vars. */
export function registerAs<S extends StandardSchemaV1>(
  namespace: string,
  schema: S,
  select: (env: Env) => unknown,
): ConfigClass<Out<S>> {
  return defineConfig(schema, { namespace, select });
}
