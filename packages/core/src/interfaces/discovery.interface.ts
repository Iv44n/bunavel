import type { Scope } from '../core.constants';
import type { Class, Token } from '../core.types';
import type { ModuleRef } from '../di/module-ref';
import type { DynamicModule } from './module-options.interface';

/**
 * A provider or controller as discovery sees it. `instance` is read when asked: undefined
 * until the provider is built, and always for a request-scoped or transient one (they have
 * no single instance; `scope` says which).
 */
export interface InstanceWrapper<T = unknown> {
  /** The token it is registered under (the class itself for a class provider or a controller). */
  readonly token: Token;
  /** The token's name. */
  readonly name: string;
  /**
   * The class whose metadata discovery reads: the provider's class, `useClass`, or the
   * constructor of a `useValue` / `useFactory` object once built.
   */
  readonly metatype: Class | undefined;
  /** The singleton instance, once built; undefined for request-scoped and transient ones. */
  readonly instance: T | undefined;
  /** The module that declares it. */
  readonly host: ModuleRef;
  /** Its lifetime: `'request'` also for one that injects something request-scoped. */
  readonly scope: Scope;
  /** For a provider request-scoped through what it injects: the tokens on the way there. */
  readonly requestChain: readonly string[] | undefined;
  /** A controller (from `getControllers()`) rather than a provider. */
  readonly isController: boolean;
}

/** Narrows `getProviders()`, `getControllers()` and `getDecoratedMethods()`. */
export interface DiscoveryOptions {
  /**
   * Only classes with metadata under this key: a decorator's `KEY`, or a key of your own
   * that a decorator writes into `ctx.metadata`.
   */
  metadataKey?: symbol | string;
  /** Only these modules (by class: every registration of a dynamic module counts). */
  include?: ReadonlyArray<Class | DynamicModule>;
  /** `getProviders()`: module class instances too. */
  includeModuleClasses?: boolean;
  /**
   * `getProviders()`: classes the app built without registering them too: guards,
   * interceptors, filters, pre-request hooks.
   */
  includeEnhancers?: boolean;
}

/** A method a discoverable decorator is on, with the value it was given. */
export interface DecoratedMethod<T> {
  readonly wrapper: InstanceWrapper;
  readonly methodName: string | symbol;
  readonly metadata: T;
}

/** What a discoverable decorator returns: usable on a class and on its public methods. */
export type DiscoverableDecoratorFn = (
  target: unknown,
  ctx: ClassDecoratorContext | ClassMethodDecoratorContext,
) => void;

/**
 * A decorator made by `DiscoveryService.createDecorator<T>()`. `@Dec(value)` on a class or a
 * public method stores `value`; discovery finds it by `Dec.KEY`.
 */
export interface DiscoverableDecorator<T> {
  (...value: undefined extends T ? [value?: T] : [value: T]): DiscoverableDecoratorFn;
  /** Its metadata key: `discovery.getProviders({ metadataKey: Dec.KEY })`. */
  readonly KEY: symbol;
}
