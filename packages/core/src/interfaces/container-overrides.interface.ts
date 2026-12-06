import type { Token } from '../core.types';
import type { ModuleImport } from './module-options.interface';
import type { Provider } from './provider.interface';

/**
 * Replacements applied while scanning, set by `@bunavel/testing` before `scan()`.
 * @internal
 */
export interface ContainerOverrides {
  /** By token: replaces the provider wherever it is registered or instantiated on its own. */
  providers: Map<Token, Provider>;
  /** By module class, dynamic module object or the promise an import list holds. */
  modules: Map<unknown, ModuleImport>;
  /** Supplies a value for a dependency no module provides (undefined: not mocked). */
  mocker?: (token: Token) => unknown;
}
