/**
 * @internal Building blocks for first-party bunavel packages (container,
 * metadata helpers, type utilities). Not covered by semver; apps should
 * import from '@bunavel/core'.
 */
// metadata
import './polyfills/symbol-metadata';
export { ownList } from './utils/own-list';
export { readMeta } from './utils/read-meta';
// strings
export { trimChar } from './utils/trim-char';
// optional peers
export type { PeerSpec } from './interfaces/peer-spec.interface';
export { isModuleNotFound } from './utils/is-module-not-found';
export { missingPeerError } from './utils/missing-peer-error';
export { requirePeer } from './utils/require-peer';
// type utilities
export type { Exact, CtxCheck } from './core.types';
export type * from './interfaces/standard-schema.interface';
// container
export type { Binding } from './interfaces/binding.interface';
export { inject, currentModuleRef } from './di/injector';
export { ModuleRef, type ProviderRecord } from './di/module-ref';
export { LazyModuleLoader } from './di/lazy-module-loader';
export { DiscoveryService } from './discovery/discovery.service';
export type { InstanceWrapper, DiscoveryOptions } from './interfaces/discovery.interface';
export type { HookRunOptions } from './interfaces/hook-run-options.interface';
export type { ContainerOverrides } from './interfaces/container-overrides.interface';
export { Container } from './di/container';
export type { InjectOptions } from './interfaces/inject-options.interface';
// modules
export type {
  ModuleOptions,
  DynamicModule,
  ModuleImport,
} from './interfaces/module-options.interface';
export { Module } from './decorators/module.decorator';
export type { InjectableOptions } from './interfaces/injectable-options.interface';
export { Injectable } from './decorators/injectable.decorator';
export { getInjectableScope } from './utils/get-injectable-scope';
export { getModuleOptions } from './utils/get-module-options';
export { isDynamicModule } from './utils/is-dynamic-module';
// tokens
export type { Class, AbstractClass, Token } from './core.types';
export { InjectionToken } from './di/injection-token';
export type {
  ClassProvider,
  ValueProvider,
  FactoryProvider,
  ExistingProvider,
  Provider,
} from './interfaces/provider.interface';
export { tokenName } from './utils/token-name';
export { isThenable } from './utils/is-thenable';
// scope
export { Scope, REQUEST, AFTER_SHUTDOWN_HOOK } from './core.constants';
export { runAfterShutdown, AFTER_SHUTDOWN_BUDGET_MS } from './di/after-shutdown';
export type { OnRequestDestroy } from './interfaces/on-request-destroy.interface';
export { RequestScope } from './di/request-scope';
export { RequestScopeRequiredError } from './errors/request-scope-required.error';
// enhancers (guards, interceptors and filters, whatever the transport)
export { Catch, getCatchTypes } from './enhancers/catch.decorator';
export {
  createFilterSelector,
  type FilterEntry,
  type SelectableFilter,
} from './enhancers/filter-selector';
export {
  bindEnhancer,
  isScoped,
  markScoped,
  scopeOf,
  type ScopedContext,
} from './enhancers/enhancer-binding';
// calls (cooperative cancellation)
export type { CallScope, AbortableCall } from './interfaces/call-scope.interface';
export type { NextOptions, InterceptorNext } from './interfaces/next-options.interface';
export { CallAbort, HELD_WORK_CAP, heldWorkCap, waitHeld } from './call/call-abort';
export { abortFor, CallAttempt, holderOf, ownerOf } from './call/call-attempt';
export { iterateInCall } from './call/iterate-in-call';
export {
  handlerMarksWanted,
  markHandler,
  runOutsideCallKeepingMark,
  takeHandlerMark,
  wantHandlerMarks,
} from './call/handler-mark';
export { nextOf } from './call/call-next';
export { guardTransaction } from './call/transaction-guard';
export {
  currentOf,
  followTransaction,
  isStand,
  rootOf,
  type TransactionLink,
} from './utils/follow-transaction';
export {
  callSignal,
  currentCall,
  runInCall,
  runOutsideCall,
  throwIfCallAborted,
} from './call/call-scope';
// observability (loggers, tracers and metrics watch calls through an app's Instrumentation)
export type {
  AttributeValue,
  Attributes,
  CallEnd,
  CallKind,
  CallOp,
  CallStart,
  Carrier,
} from './interfaces/observed-call.interface';
export type {
  CallObserver,
  FrameworkLogger,
  FrameworkLoggerFactory,
  MetricPoint,
  MetricSource,
} from './interfaces/call-observer.interface';
export { Instrumentation, observe } from './observe/instrumentation';
export { observeLeaf } from './observe/observe-leaf';
export {
  adoptClientFetch,
  clientFetchCall,
  markClientFetch,
  setClientFetchAdopter,
  type ClientFetchAdopter,
} from './observe/client-fetch';
export {
  ObservedCall,
  currentObservedCall,
  failObservedCall,
  runDetached,
} from './observe/observed-call';
export { httpDetails, type HttpDetails } from './observe/http-details';
export { bodyKind, probeResponse, readableHeaders } from './observe/response-body';
export { epochMs, originMs } from './observe/clock';
export { attributeValue } from './observe/attribute-value';
export {
  appLogger,
  bindLoggerOption,
  boundToApp,
  frameworkLogger,
  instrumentationHere,
  instrumentationOf,
} from './observe/framework-logger';
export { isSecretKey, redactText } from './observe/redact';
