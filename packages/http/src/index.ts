import '@bunavel/core';

export { Bunavel, Application, SHUTDOWN_SIGNAL } from './app';
export type {
  OnModuleInit,
  OnApplicationBootstrap,
  BeforeShutdown,
  OnModuleDestroy,
  BeforeApplicationShutdown,
  OnApplicationShutdown,
  ListenOptions,
  RouteEntry,
  RouteDefinition,
} from './app';
export { Context } from './http/context';
export { REQUEST } from './http/scope';
export type { RouteInfo, Register, User } from './http/context';
export * from './http/decorators';
export type { Routes } from './http/router';
export type { StaticAssetsOptions } from './http/static';
export type { HtmlOptions } from './http/html';
export { MiddlewareConsumer } from './http/middleware';
export type {
  Middleware,
  MiddlewareFunction,
  MiddlewareItem,
  Next,
  RouteTarget,
  ConfiguresMiddleware,
  MiddlewareConfigProxy,
} from './http/middleware';
export * from './http/exceptions';
export { UploadedFile, UploadedFiles, randomFilename, parseSize } from './http/upload';
export type {
  FileOptions,
  SingleFileOptions,
  MultipleFilesOptions,
  FileRule,
  FilesSpec,
  Size,
  UploadedFilesOf,
} from './http/upload';
export { sse, formatSse } from './http/sse';
export type { SseMessage, SseOptions, SseSource } from './http/sse';
export { classifySqlError, ErrorMappers, sqlErrors, validationErrors } from './http/errors';
export type { ErrorMapper, SqlErrorKind, SqlErrorsOptions } from './http/errors';
export { requestId } from './http/request-id';
export type { RequestIdOptions } from './http/request-id';
export type {
  Ctx,
  RequestContext,
  CanActivate,
  Interceptor,
  ExceptionFilter,
  RouteSchemas,
  HttpMethod,
} from './http/types';
