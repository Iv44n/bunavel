// Public API. First-party packages use '@bunavel/core/internal' for the rest.
import './polyfills/symbol-metadata';

export { inject } from './di/injector';
export { ModuleRef } from './di/module-ref';
export { LazyModuleLoader } from './di/lazy-module-loader';
export type { LazyModuleSource } from './interfaces/lazy-module.interface';
export { DiscoveryService } from './discovery/discovery.service';
export type {
  DecoratedMethod,
  DiscoverableDecorator,
  DiscoverableDecoratorFn,
  DiscoveryOptions,
  InstanceWrapper,
} from './interfaces/discovery.interface';
export type { InjectOptions } from './interfaces/inject-options.interface';
export { Module } from './decorators/module.decorator';
export { Injectable } from './decorators/injectable.decorator';
export type {
  DynamicModule,
  ModuleOptions,
  ModuleImport,
} from './interfaces/module-options.interface';
export type { InjectableOptions } from './interfaces/injectable-options.interface';
export { Scope } from './core.constants';
export { RequestScope } from './di/request-scope';
export { RequestScopeRequiredError } from './errors/request-scope-required.error';
export type { OnRequestDestroy } from './interfaces/on-request-destroy.interface';
export { InjectionToken } from './di/injection-token';
export type { Class, AbstractClass, Token } from './core.types';
export type { Provider } from './interfaces/provider.interface';
export type { StandardSchemaV1 } from './interfaces/standard-schema.interface';
export type { CallScope } from './interfaces/call-scope.interface';
export type { NextOptions, InterceptorNext } from './interfaces/next-options.interface';
export { callSignal, currentCall, runOutsideCall, throwIfCallAborted } from './call/call-scope';
