import { readMeta } from '../core/metadata';
import type { Class, Provider, Token } from './tokens';

const MODULE = Symbol.for('bunavel:module');
const INJECTABLE = Symbol.for('bunavel:injectable');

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

export function Module(options: ModuleOptions) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[MODULE] = options;
  };
}

/** Optional marker; any class can be a provider since deps come from `inject()`. */
export function Injectable() {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[INJECTABLE] = true;
  };
}

export function getModuleOptions(target: Class): ModuleOptions | undefined {
  return readMeta<ModuleOptions>(target, MODULE);
}

export function isDynamicModule(value: unknown): value is DynamicModule {
  return typeof value === 'object' && value !== null && 'module' in value;
}
