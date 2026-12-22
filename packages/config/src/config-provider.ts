import type { ModuleRef, Provider } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import { ConfigValidationError } from './config-validation.error';
import type { Env, IssueFormatter } from './config.types';
import type { ConfigClass } from './interfaces/config-class.interface';
import { loadConfig } from './load-config';

const validators = new WeakMap<Provider, () => Promise<unknown>>();

export function configProvider(
  cls: ConfigClass,
  env: Env,
  formatIssue: IssueFormatter | undefined,
): Provider {
  const validate = () => loadConfig(cls, env, formatIssue);
  const provider: Provider = {
    provide: cls,
    useFactory: async () => {
      // Read before the first await, while the injection context lasts; none if called by hand.
      const modules = currentModuleRef()?.container.modules ?? [];

      try {
        return await validate();
      } catch (error) {
        if (!(error instanceof ConfigValidationError)) throw error;

        throw await withOtherInvalid(error, provider, modules);
      }
    },
  };

  validators.set(provider, validate);

  return provider;
}

async function withOtherInvalid(
  failed: ConfigValidationError,
  provider: Provider,
  modules: readonly ModuleRef[],
): Promise<ConfigValidationError> {
  const errors = new Map<string, ConfigValidationError>();
  const thrown: unknown[] = [];

  for (const record of modules.flatMap((m) => [...m.records.values()])) {
    const validate = validators.get(record.provider);

    if (!validate || record.state === 'done') continue;

    try {
      if (record.provider === provider) throw failed;

      await validate();
    } catch (error) {
      if (error instanceof ConfigValidationError) errors.set(error.message, error);
      else thrown.push(error);
    }
  }

  errors.set(failed.message, failed);

  return ConfigValidationError.join(
    [...errors.values()],
    thrown.length ? { cause: thrown[0] } : {},
  );
}
