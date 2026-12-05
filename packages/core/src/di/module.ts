import { readMeta } from '../core/metadata';
import type { Scope } from './scope';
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

export interface InjectableOptions {
  /** `Scope.REQUEST`: one instance per request; `Scope.TRANSIENT`: one per injection. */
  scope?: Scope;
}

/**
 * Optional marker; any class can be a provider since deps come from `inject()`. Pass
 * `{ scope }` to change its lifetime (also works on controllers, guards and gateways).
 */
export function Injectable(options: InjectableOptions = {}) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[INJECTABLE] = options;
  };
}

/** The scope declared with `@Injectable({ scope })`, if any. */
export function getInjectableScope(target: Function): Scope | undefined {
  return readMeta<InjectableOptions>(target, INJECTABLE)?.scope;
}

export function getModuleOptions(target: Class): ModuleOptions | undefined {
  return readMeta<ModuleOptions>(target, MODULE);
}

export function isDynamicModule(value: unknown): value is DynamicModule {
  return typeof value === 'object' && value !== null && 'module' in value;
}
