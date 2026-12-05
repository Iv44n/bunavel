// Public API. First-party packages use '@bunavel/core/internal' for the rest.
import './core/metadata';

export { inject, ModuleRef } from './di/container';
export type { InjectOptions } from './di/container';
export { Module, Injectable } from './di/module';
export type { DynamicModule, ModuleOptions, ModuleImport, InjectableOptions } from './di/module';
export { Scope, RequestScope, RequestScopeRequiredError } from './di/scope';
export type { OnRequestDestroy } from './di/scope';
export { InjectionToken } from './di/tokens';
export type { Class, AbstractClass, Token, Provider } from './di/tokens';
export type { StandardSchemaV1 } from './core/standard-schema';
