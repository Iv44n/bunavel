import type { StandardSchemaV1 } from '@bunavel/core';
import { ownList, readMeta } from '@bunavel/core/internal';
import type {
  ExampleObject,
  HeaderObject,
  JsonSchema,
  ParameterObject,
  SecurityRequirementObject,
  StandardJSONSchemaV1,
} from './types';

const OPENAPI = Symbol.for('bunavel:openapi');

/** A route-declared or decorator-declared schema: Standard Schema, or Standard JSON Schema. */
export type TypeSchema = StandardSchemaV1 | StandardJSONSchemaV1;

export interface ApiOperationOptions {
  summary?: string;
  description?: string;
  /** Default: `${Controller}_${method}` (Nest's default), or the `operationIdFactory` option. */
  operationId?: string;
  deprecated?: boolean;
  /** Added to the controller's @ApiTags(). */
  tags?: string[];
  externalDocs?: { url: string; description?: string };
}

export type ResponseStatus = number | 'default' | '1XX' | '2XX' | '3XX' | '4XX' | '5XX';

export interface ApiResponseOptions {
  /** Default 200. */
  status?: ResponseStatus;
  /** Default: the HTTP status text ('OK', 'Not Found'). */
  description?: string;
  /** The body's schema (described as the schema's output). */
  type?: TypeSchema;
  /** Raw JSON Schema for the body, when there's no Standard Schema for it. */
  schema?: JsonSchema;
  /** The body is an array of `type`. */
  isArray?: boolean;
  /** Default 'application/json' when a type or schema is given; otherwise no content. */
  contentType?: string | string[];
  headers?: Record<string, HeaderObject>;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}

export interface ApiBodyOptions {
  description?: string;
  /** Overrides the route's body schema (or documents a body the route doesn't validate). */
  type?: TypeSchema;
  schema?: JsonSchema;
  isArray?: boolean;
  /** Default true when the route validates a body. */
  required?: boolean;
  /** Default 'application/json'. Bodies are parsed by content type: JSON, form data or text. */
  contentType?: string | string[];
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}

export interface ApiParameterOptions {
  name: string;
  description?: string;
  /** Default: from the route schema, else true for path params and false otherwise. */
  required?: boolean;
  deprecated?: boolean;
  type?: TypeSchema;
  schema?: JsonSchema;
  example?: unknown;
}

export type OpenApiMeta =
  | { kind: 'tags'; value: string[] }
  | { kind: 'operation'; value: ApiOperationOptions }
  | { kind: 'response'; value: ApiResponseOptions }
  | { kind: 'body'; value: ApiBodyOptions }
  | { kind: 'parameter'; value: ApiParameterOptions & { in: ParameterObject['in'] } }
  | { kind: 'security'; value: SecurityRequirementObject; bearer?: boolean }
  | { kind: 'exclude'; value: true };

export type OpenApiEntry = OpenApiMeta & {
  /** undefined: declared on the class. */
  key: string | symbol | undefined;
};

type ClassOrMethodContext = ClassDecoratorContext | ClassMethodDecoratorContext;

function add(meta: OpenApiMeta) {
  return (_target: unknown, ctx: ClassOrMethodContext) => {
    ownList<OpenApiEntry>(ctx.metadata, OPENAPI).push({
      ...meta,
      key: ctx.kind === 'class' ? undefined : ctx.name,
    });
  };
}

/** Group a controller's (or one route's) operations. Default: the controller name, minus 'Controller'. */
export const ApiTags = (...tags: string[]) => add({ kind: 'tags', value: tags });

/** Summary, description, operationId and deprecation for one route. */
export function ApiOperation(options: ApiOperationOptions) {
  const decorate = add({ kind: 'operation', value: options });
  return (target: unknown, ctx: ClassMethodDecoratorContext) => decorate(target, ctx);
}

/** Document a response. On a controller, it applies to every route in it. */
export const ApiResponse = (options: ApiResponseOptions) =>
  add({ kind: 'response', value: { status: 200, ...options } });

const withStatus =
  (status: ResponseStatus) =>
  (options: Omit<ApiResponseOptions, 'status'> = {}) =>
    ApiResponse({ ...options, status });

export const ApiOkResponse = withStatus(200);
export const ApiCreatedResponse = withStatus(201);
export const ApiAcceptedResponse = withStatus(202);
export const ApiNoContentResponse = withStatus(204);
export const ApiBadRequestResponse = withStatus(400);
export const ApiUnauthorizedResponse = withStatus(401);
export const ApiForbiddenResponse = withStatus(403);
export const ApiNotFoundResponse = withStatus(404);
export const ApiConflictResponse = withStatus(409);
export const ApiUnprocessableEntityResponse = withStatus(422);
export const ApiTooManyRequestsResponse = withStatus(429);
export const ApiInternalServerErrorResponse = withStatus(500);
export const ApiDefaultResponse = withStatus('default');

/** Describe the request body: a description, content types, or a schema the route doesn't validate. */
export const ApiBody = (options: ApiBodyOptions) => add({ kind: 'body', value: options });

/** Describe (or add) a path parameter. */
export const ApiParam = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'path' } });
/** Describe (or add) a query parameter. */
export const ApiQuery = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'query' } });
/** Describe (or add) a request header. */
export const ApiHeader = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'header' } });
/** Describe (or add) a cookie parameter. */
export const ApiCookie = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'cookie' } });

/**
 * Require a security scheme (by its name in `securitySchemes`). Several decorators mean any
 * one of them is accepted. Explicit requirements win over the `security` option's default.
 */
export const ApiSecurity = (name: string, scopes: string[] = []) =>
  add({ kind: 'security', value: { [name]: scopes } });

/** Require a bearer token. Defines an `http` bearer scheme under `name` unless you defined one. */
export const ApiBearerAuth = (name = 'bearer') =>
  add({ kind: 'security', value: { [name]: [] }, bearer: true });

/** Require a cookie scheme (define it in `securitySchemes`, with the cookie's name). */
export const ApiCookieAuth = (name = 'cookie') => ApiSecurity(name);

/** Leave this route out of the document. */
export function ApiExcludeEndpoint() {
  const decorate = add({ kind: 'exclude', value: true });
  return (target: unknown, ctx: ClassMethodDecoratorContext) => decorate(target, ctx);
}

/** Leave every route of this controller out of the document. */
export function ApiExcludeController() {
  const decorate = add({ kind: 'exclude', value: true });
  return (target: unknown, ctx: ClassDecoratorContext) => decorate(target, ctx);
}

/** @internal Declarations for one route: class-level first, then the method's own. */
export function getOpenApiMeta(target: Function, key: string): OpenApiEntry[] {
  const all = readMeta<OpenApiEntry[]>(target, OPENAPI) ?? [];
  return [
    ...all.filter((e) => e.key === undefined),
    ...all.filter((e) => e.key !== undefined && String(e.key) === key),
  ];
}
