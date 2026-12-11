import { type Class, type ModuleRef, RequestScopeRequiredError } from '@bunavel/core';

/** A provider that has to be a singleton (mounts, module classes): a clear error otherwise. */
export function singleton<T>(mod: ModuleRef, cls: Class<T>, what: string): T {
  try {
    return mod.instantiate(cls);
  } catch (error) {
    if (!(error instanceof RequestScopeRequiredError)) throw error;

    const why =
      error.chain.length > 1
        ? `it injects ${error.chain.slice(1).join(' → ')}`
        : 'it is declared request-scoped';

    throw new Error(
      `${what} ${cls.name} can't be request-scoped (${why}): ` +
        'it is built once at boot. Inject the request-scoped provider where requests are handled instead',
      { cause: error },
    );
  }
}
