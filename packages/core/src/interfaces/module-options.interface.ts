import type { Class, Token } from '../core.types';
import type { Provider } from './provider.interface';

export interface ModuleOptions {
  imports?: ModuleImport[];
  providers?: Provider[];
  controllers?: Class[];
  /** Tokens (or imported modules, to re-export them) visible to importers. */
  exports?: Array<Token | ModuleImport>;
  /** Global modules' exports are visible everywhere without importing. */
  global?: boolean;
}

export interface DynamicModule extends ModuleOptions {
  module: Class;
}

export type ModuleImport = Class | DynamicModule | Promise<DynamicModule>;
