import { STATUS_CODES } from 'node:http';
import type { Application, RouteDefinition } from '@bunavel/http';
import {
  getOpenApiMeta,
  type ApiParameterOptions,
  type OpenApiEntry,
  type OpenApiMeta,
} from './decorators';
import { SchemaConversionError, SchemaRegistry, toJsonSchema } from './schema';
import type {
  ComponentsObject,
  InfoObject,
  JsonSchema,
  MediaTypeObject,
  OpenApiDocument,
  OperationObject,
  ParameterObject,
  PathItemMethod,
  PathItemObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  SchemaConverter,
  SchemaIO,
  SchemaLike,
  SecurityRequirementObject,
  SecuritySchemeObject,
  ServerObject,
  TagObject,
} from './types';

export interface OpenApiDocumentOptions {
  /** Default title 'API', version '1.0.0'. */
  info?: Partial<InfoObject>;
  servers?: ServerObject[];
  /** Descriptions for tags; tags used by routes but not listed here are appended. */
  tags?: TagObject[];
  externalDocs?: { url: string; description?: string };
  /** e.g. `{ bearer: { type: 'http', scheme: 'bearer' } }`. */
  securitySchemes?: Record<string, SecuritySchemeObject>;
  /**
   * The requirement for routes behind a guard (global, controller or route), unless the route
   * is `@Public()` or declares its own with @ApiSecurity()/@ApiBearerAuth(). Routes without
   * guards are documented as open.
   */
  security?: SecurityRequirementObject[];
  /** Merged into the generated components (your schemas keep their names). */
  components?: ComponentsObject;
  /**
   * Extra path items, merged over the generated ones. Mounts (`app.mount()`, `@Mount()`) and
   * static files aren't documented otherwise: their routes are opaque to bunavel.
   */
  paths?: Record<string, PathItemObject>;
  /** For schema libraries without Standard JSON Schema support (see the README). */
  schemaConverter?: SchemaConverter;
  /** Passed to `~standard.jsonSchema.input/output()` as `libraryOptions`. */
  libraryOptions?: Record<string, unknown>;
  /** Default: `${controller}_${handler}`, Nest's default. Must be unique. */
  operationIdFactory?: (controller: string, handler: string, method: string) => string;
  /**
   * Default true: document the errors bunavel itself produces: 400 for routes that validate,
   * 403 for routes behind guards, 401 for routes with a security requirement.
   */
  errorResponses?: boolean;
}

const OPENAPI_VERSION = '3.1.0';
/** @Public() from bunavel/auth (read by key, so this package doesn't depend on it). */
const IS_PUBLIC = Symbol.for('bunavel:auth:public');
const IGNORED_HEADERS = new Set(['accept', 'content-type', 'authorization']);

type RouteLike = Pick<Application, 'routeDefinitions'>;

type Pending = {
  route: RouteDefinition;
  meta: OpenApiEntry[];
  op: OperationObject;
  /** Names anonymous schemas that must be hoisted (recursive ones). */
  hint: string;
  /** 'GET /users/:id', for warnings. */
  label: string;
};

/** A path parameter: its name in the document, and the route's own name for it. */
type PathParam = { name: string; source: string; wildcard: boolean };

const warn = (message: string) => console.warn(`[bunavel] OpenAPI: ${message}`);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pascal = (s: string) =>
  s
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join('');

/** A Bun route path as an OpenAPI path: ':id' → '{id}', a final '*' or '*name' → '{name}'. */
export function toOpenApiPath(path: string): {
  path: string;
  params: Array<{ name: string; wildcard: boolean }>;
} {
  const params: Array<{ name: string; wildcard: boolean }> = [];
  const segments = path.split('/');
  const out = segments.map((seg, i) => {
    let name: string;
    let wildcard = false;
    if (seg.startsWith('*') && i === segments.length - 1) {
      name = seg.slice(1) || 'wildcard';
      wildcard = true;
    } else if (seg.startsWith(':')) {
      // Like Bun, a segment is named after its last ':' ('/:from-:to' → to).
      name = seg.slice(seg.lastIndexOf(':') + 1);
    } else {
      return seg;
    }
    while (params.some((p) => p.name === name)) name = `${name}_`;
    params.push({ name, wildcard });
    return `{${name}}`;
  });
  return { path: out.join('/') || '/', params };
}

function statusDescription(status: string): string {
  if (status === 'default') return 'Default response';
  if (/^\dXX$/.test(status)) {
    return (
      { '1': 'Informational', '2': 'Success', '3': 'Redirect', '4': 'Client error' }[status[0]!] ??
      'Server error'
    );
  }
  return STATUS_CODES[status] ?? 'Response';
}

const isSuccess = (status: string) => status === 'default' || /^[123]/.test(status);

const contentTypes = (value: string | string[] | undefined): string[] =>
  value === undefined ? ['application/json'] : Array.isArray(value) ? value : [value];

/**
 * Build an OpenAPI 3.1 document from the app's compiled routes: controller routes only
 * (gateways, mounts and static files are left out). Compiles the routes if needed, so call
 * OpenApiModule.setup() first when you also serve the document.
 */
export function createDocument(
  app: RouteLike,
  options: OpenApiDocumentOptions = {},
): OpenApiDocument {
  return new DocumentBuilder(options).build(app.routeDefinitions());
}

class DocumentBuilder {
  private readonly registry: SchemaRegistry;
  private readonly securitySchemes: Record<string, SecuritySchemeObject | ReferenceObject>;
  private readonly responses: Record<string, ResponseObject | ReferenceObject>;
  private readonly operationIds = new Set<string>();
  private readonly usedTags: string[] = [];
  private readonly usedSchemes = new Set<string>();
  private readonly bearerNames = new Set<string>();

  constructor(private readonly options: OpenApiDocumentOptions) {
    this.registry = new SchemaRegistry(options.components?.schemas);
    this.securitySchemes = {
      ...options.components?.securitySchemes,
      ...options.securitySchemes,
    };
    this.responses = { ...options.components?.responses };
  }

  build(routes: readonly RouteDefinition[]): OpenApiDocument {
    const paths: Record<string, PathItemObject> = {};
    const pending: Pending[] = [];
    // '/p/{}' → the first templated path with that shape and its parameter names.
    const shapes = new Map<string, { path: string; names: string[] }>();
    // Requests first, for every route: a named schema's input shape claims the plain name, and
    // an output that differs (zod closes objects and requires defaulted fields) gets 'Output'.
    for (const route of routes) {
      if (route.kind !== 'controller' || route.method === '*' || !route.controller) continue;
      const meta = getOpenApiMeta(route.controller, route.handler);
      if (meta.some((m) => m.kind === 'exclude')) continue;
      const converted = toOpenApiPath(route.path);
      const method = route.method.toLowerCase() as PathItemMethod;
      // OpenAPI treats '/p/{id}' and '/p/{pid}' as the same path, which may appear only once:
      // a later route (GET /p/:id, POST /p/:pid) uses the first route's parameter names. A
      // ':param' and a '*' rest segment are different routes, so they never merge.
      let k = 0;
      const shape = converted.path.replaceAll(/\{[^}]*\}/g, () =>
        converted.params[k++]?.wildcard ? '{*}' : '{}',
      );
      const first = shapes.get(shape);
      let path = converted.path;
      let names = converted.params.map((p) => p.name);
      if (!first) shapes.set(shape, { path, names });
      else if (!paths[first.path]?.[method]) ({ path, names } = first);
      else if (first.path !== path) {
        warn(
          `${route.method} ${route.path}: '${path}' is equivalent to '${first.path}', which ` +
            `already has a ${route.method}; both are listed, but OpenAPI tools may reject that`,
        );
      }
      // Still taken ('/f/:name' and '/f/*name' both give '/f/{name}'): rename the last parameter.
      const taken = (p: string) => paths[p]?.[method] !== undefined;
      while (names.length > 0 && taken(path)) {
        names = [...names.slice(0, -1), `${names.at(-1)}_`];
        let i = 0;
        path = path.replaceAll(/\{[^}]*\}/g, () => `{${names[i++]}}`);
      }
      const params: PathParam[] = converted.params.map((p, i) => ({
        name: names[i] ?? p.name,
        source: p.name,
        wildcard: p.wildcard,
      }));
      const part = this.request(route, meta, params);
      (paths[path] ??= {})[method] = part.op;
      pending.push(part);
    }
    for (const part of pending) this.respond(part);
    for (const [path, item] of Object.entries(this.options.paths ?? {})) {
      paths[path] = { ...paths[path], ...item };
    }

    for (const name of this.usedSchemes) {
      if (this.securitySchemes[name]) continue;
      if (this.bearerNames.has(name))
        this.securitySchemes[name] = { type: 'http', scheme: 'bearer' };
      else warn(`security scheme '${name}' is used but not defined in securitySchemes`);
    }

    const doc: OpenApiDocument = {
      openapi: OPENAPI_VERSION,
      info: { title: 'API', version: '1.0.0', ...this.options.info },
      ...(this.options.servers?.length ? { servers: this.options.servers } : {}),
      paths,
    };
    const components: ComponentsObject = { ...this.options.components };
    if (Object.keys(this.registry.schemas).length) components.schemas = this.registry.schemas;
    if (Object.keys(this.responses).length) components.responses = this.responses;
    if (Object.keys(this.securitySchemes).length) components.securitySchemes = this.securitySchemes;
    if (Object.keys(components).length) doc.components = components;
    const tags = [...(this.options.tags ?? [])];
    for (const name of this.usedTags) if (!tags.some((t) => t.name === name)) tags.push({ name });
    if (tags.length) doc.tags = tags;
    if (this.options.externalDocs) doc.externalDocs = this.options.externalDocs;
    return doc;
  }

  /** An operation's identity, parameters and request body. */
  private request(route: RouteDefinition, meta: OpenApiEntry[], pathParams: PathParam[]): Pending {
    const controller = route.controller!.name;
    const label = `${route.method} ${route.path}`;
    const declared = Object.assign(
      {},
      ...meta.flatMap((m) => (m.kind === 'operation' ? [m.value] : [])),
    ) as Extract<OpenApiMeta, { kind: 'operation' }>['value'];

    const op: OperationObject = { responses: {} };
    let operationId =
      declared.operationId ??
      this.options.operationIdFactory?.(controller, route.handler, route.method) ??
      `${controller}_${route.handler}`;
    if (this.operationIds.has(operationId)) {
      if (declared.operationId) warn(`duplicate operationId '${operationId}' (${label})`);
      let n = 2;
      while (this.operationIds.has(`${operationId}_${n}`)) n++;
      operationId = `${operationId}_${n}`;
    }
    this.operationIds.add(operationId);
    op.operationId = operationId;
    const hint = pascal(operationId);

    const tags = [
      ...meta.flatMap((m) => (m.kind === 'tags' ? m.value : [])),
      ...(declared.tags ?? []),
    ];
    if (tags.length === 0) tags.push(controller.replace(/Controller$/, '') || controller);
    op.tags = [...new Set(tags)];
    for (const t of op.tags) if (!this.usedTags.includes(t)) this.usedTags.push(t);
    if (declared.summary) op.summary = declared.summary;
    if (declared.description) op.description = declared.description;
    if (declared.externalDocs) op.externalDocs = declared.externalDocs;
    if (declared.deprecated) op.deprecated = true;

    const parameters = this.parameters(route, meta, pathParams, hint, label);
    if (parameters.length) op.parameters = parameters;
    const body = this.requestBody(route, meta, hint, label);
    if (body) op.requestBody = body;
    return { route, meta, op, hint, label };
  }

  /** An operation's responses and security. */
  private respond({ route, meta, op, hint, label }: Pending): void {
    for (const m of meta) {
      if (m.kind !== 'response') continue;
      const { status = 200, description, type, schema, isArray, contentType, headers } = m.value;
      const code = String(status);
      const res: ResponseObject = { description: description ?? statusDescription(code) };
      const source = type ?? schema;
      if (source || contentType || m.value.example !== undefined || m.value.examples) {
        const json = source
          ? this.schema(source, 'output', `${hint}Response${code}`, `${label} response ${code}`)
          : undefined;
        res.content = this.content(json, isArray, contentType, m.value.example, m.value.examples);
      }
      if (headers) res.headers = headers;
      op.responses[code] = res;
    }
    if (!Object.keys(op.responses).some(isSuccess)) {
      op.responses['200'] = { description: statusDescription('200') };
    }

    const security = this.security(route, meta);
    if (security) op.security = security;

    if (this.options.errorResponses !== false) {
      const s = route.schemas;
      if (s && (s.body || s.query || s.params || s.headers)) {
        this.errorResponse(op, '400', 'ValidationError');
      }
      if (security?.some((r) => Object.keys(r).length > 0)) {
        this.errorResponse(op, '401', 'Unauthorized');
      }
      // @Public() routes let anonymous callers through, so guards aren't documented as a 403.
      if (route.guards.length > 0 && !isPublic(route)) this.errorResponse(op, '403', 'Forbidden');
    }
  }

  private parameters(
    route: RouteDefinition,
    meta: OpenApiEntry[],
    pathParams: PathParam[],
    hint: string,
    label: string,
  ): ParameterObject[] {
    const out: ParameterObject[] = [];
    const schemas = route.schemas;

    const pathProps = schemas?.params
      ? this.properties(schemas.params, `${hint}Params`, `${label} params`)
      : undefined;
    for (const { name, source, wildcard } of pathParams) {
      const prop = pathProps?.props.find((p) => p.name === source);
      const param: ParameterObject = {
        name,
        in: 'path',
        required: true,
        schema: prop?.schema ?? { type: 'string' },
      };
      describe(param, prop?.schema);
      if (wildcard && !param.description) {
        param.description = "The rest of the path after the prefix (may contain '/')";
      }
      out.push(param);
    }

    if (schemas?.query) {
      const props = this.properties(schemas.query, `${hint}Query`, `${label} query`);
      if (props?.whole) {
        // Not a plain object (a union, say): one form-exploded object parameter describes it.
        out.push({ name: 'query', in: 'query', schema: props.whole, style: 'form', explode: true });
      }
      for (const p of props?.props ?? []) {
        const param: ParameterObject = {
          name: p.name,
          in: 'query',
          required: p.required,
          schema: p.schema,
        };
        describe(param, p.schema);
        out.push(param);
      }
    }

    if (schemas?.headers) {
      const props = this.properties(schemas.headers, `${hint}Headers`, `${label} headers`);
      if (props?.whole) {
        warn(`${label}: the headers schema isn't an object, so its headers aren't listed`);
      }
      for (const p of props?.props ?? []) {
        // The spec ignores these as parameters: content negotiation and security cover them.
        if (IGNORED_HEADERS.has(p.name.toLowerCase())) continue;
        const param: ParameterObject = {
          name: p.name,
          in: 'header',
          required: p.required,
          schema: p.schema,
        };
        describe(param, p.schema);
        out.push(param);
      }
    }

    for (const m of meta) {
      if (m.kind !== 'parameter') continue;
      this.applyParameter(out, m.value, pathParams, hint, label);
    }
    return out;
  }

  private applyParameter(
    out: ParameterObject[],
    options: ApiParameterOptions & { in: ParameterObject['in'] },
    pathParams: PathParam[],
    hint: string,
    label: string,
  ): void {
    let name = options.name;
    if (options.in === 'header' && IGNORED_HEADERS.has(name.toLowerCase())) {
      warn(
        `${label}: @ApiHeader('${name}') is ignored by OpenAPI; use securitySchemes or contentType`,
      );
      return;
    }
    // A path parameter may be named as the route names it, when the document renamed it.
    if (options.in === 'path') name = pathParams.find((p) => p.source === name)?.name ?? name;
    // Header names are case-insensitive.
    const same = (p: ParameterObject) =>
      p.in === options.in &&
      (options.in === 'header' ? p.name.toLowerCase() === name.toLowerCase() : p.name === name);
    let param = out.find(same);
    if (!param) {
      if (options.in === 'path') {
        warn(`${label}: @ApiParam('${name}') isn't a parameter of the path`);
        return;
      }
      param = { name, in: options.in, schema: { type: 'string' } };
      out.push(param);
    }
    const source = options.type ?? options.schema;
    if (source) {
      param.schema = this.schema(
        source,
        'input',
        `${hint}${pascal(name)}`,
        `${label} ${options.in} '${name}'`,
      );
    }
    if (options.in === 'path') param.required = true;
    else if (options.required !== undefined) param.required = options.required;
    if (options.description !== undefined) param.description = options.description;
    if (options.deprecated !== undefined) param.deprecated = options.deprecated;
    if (options.example !== undefined) param.example = options.example;
  }

  private requestBody(
    route: RouteDefinition,
    meta: OpenApiEntry[],
    hint: string,
    label: string,
  ): RequestBodyObject | undefined {
    const declared = Object.assign(
      {},
      ...meta.flatMap((m) => (m.kind === 'body' ? [m.value] : [])),
    ) as Extract<OpenApiMeta, { kind: 'body' }>['value'];
    const source = declared.type ?? declared.schema ?? route.schemas?.body;
    const hasDeclared = meta.some((m) => m.kind === 'body');
    if (!source && !hasDeclared) return undefined;
    const json = source ? this.schema(source, 'input', `${hint}Body`, `${label} body`) : undefined;
    const body: RequestBodyObject = {
      required: declared.required ?? true,
      content: this.content(
        json,
        declared.isArray,
        declared.contentType,
        declared.example,
        declared.examples,
      ),
    };
    if (declared.description) body.description = declared.description;
    return body;
  }

  private content(
    schema: JsonSchema | undefined,
    isArray: boolean | undefined,
    types: string | string[] | undefined,
    example: unknown,
    examples: MediaTypeObject['examples'],
  ): Record<string, MediaTypeObject> {
    const media: MediaTypeObject = {};
    if (schema) media.schema = isArray ? { type: 'array', items: schema } : schema;
    if (example !== undefined) media.example = example;
    if (examples) media.examples = examples;
    return Object.fromEntries(contentTypes(types).map((t) => [t, { ...media }]));
  }

  /**
   * Requirements for a route: declared, else the default for guarded routes. A @Public()
   * route keeps only requirements declared on the method itself (a controller-wide
   * @ApiBearerAuth() doesn't make its public routes look secured).
   */
  private security(
    route: RouteDefinition,
    meta: OpenApiEntry[],
  ): SecurityRequirementObject[] | undefined {
    const open = isPublic(route);
    const declared = meta.flatMap((m) =>
      m.kind === 'security' && !(open && m.key === undefined) ? [m] : [],
    );
    const seen = new Set<string>();
    const unique = declared.filter((m) => {
      const key = JSON.stringify(m.value);
      return seen.has(key) ? false : (seen.add(key), true);
    });
    let result: SecurityRequirementObject[] | undefined;
    if (unique.length) result = unique.map((m) => m.value);
    else if (this.options.security?.length && route.guards.length > 0 && !open) {
      result = this.options.security;
    }
    for (const req of result ?? []) for (const name of Object.keys(req)) this.usedSchemes.add(name);
    // @ApiBearerAuth() names can be defined automatically.
    for (const m of unique)
      if (m.bearer) for (const n of Object.keys(m.value)) this.bearerNames.add(n);
    return result;
  }

  private errorResponse(op: OperationObject, status: string, name: string): void {
    if (op.responses[status]) return;
    if (!this.responses[name]) {
      const error: JsonSchema = {
        type: 'object',
        properties: { statusCode: { type: 'integer' }, message: { type: 'string' } },
        required: ['statusCode', 'message'],
      };
      if (name === 'ValidationError') {
        const issues: JsonSchema = {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              in: { type: 'string', enum: ['body', 'query', 'params', 'headers'] },
              path: { type: 'string' },
              message: { type: 'string' },
            },
            required: ['in', 'path', 'message'],
          },
        };
        error.properties = { ...(error.properties as JsonSchema), issues };
      }
      const schemaName = name === 'ValidationError' ? 'ValidationError' : 'HttpError';
      const ref = this.registry.add(
        { $defs: { [schemaName]: error }, $ref: `#/$defs/${schemaName}` },
        'output',
        schemaName,
      );
      this.responses[name] = {
        description: statusDescription(status),
        content: { 'application/json': { schema: ref } },
      };
    }
    op.responses[status] = { $ref: `#/components/responses/${name}` };
  }

  /** Convert and register a schema; undefined (after a warning) if it can't be converted. */
  private convert(
    source: SchemaLike,
    io: SchemaIO,
    hint: string,
    where: string,
    consequence: string,
  ): JsonSchema | undefined {
    let json: JsonSchema;
    try {
      json = toJsonSchema(source, io, this.options.schemaConverter, this.options.libraryOptions);
    } catch (error) {
      if (!(error instanceof SchemaConversionError)) throw error;
      warn(`${where}: ${error.message}; ${consequence}`);
      return undefined;
    }
    return this.registry.add(json, io, hint);
  }

  /** A schema for the document, with $defs hoisted; `{}` (any) if it can't be converted. */
  private schema(source: SchemaLike, io: SchemaIO, hint: string, where: string): JsonSchema {
    return this.convert(source, io, hint, where, 'documented as any value') ?? {};
  }

  /**
   * An object schema's properties, for listing as parameters; `whole` when the schema isn't
   * a plain object; undefined when it can't be converted (nothing is listed).
   */
  private properties(
    source: SchemaLike,
    hint: string,
    where: string,
  ):
    | {
        props: Array<{ name: string; schema: JsonSchema; required: boolean }>;
        whole: JsonSchema | undefined;
      }
    | undefined {
    const whole = this.convert(source, 'input', hint, where, "so its parameters aren't listed");
    if (!whole) return undefined;
    const resolved = this.registry.resolve(whole);
    const properties = resolved.properties;
    if (!isRecord(properties)) return { props: [], whole };
    const required = Array.isArray(resolved.required) ? resolved.required : [];
    return {
      props: Object.entries(properties).map(([name, schema]) => ({
        name,
        schema: isRecord(schema) ? schema : {},
        required: required.includes(name),
      })),
      whole: undefined,
    };
  }
}

const isPublic = (route: RouteDefinition) => route.metadata.get(IS_PUBLIC) === true;

/** Lift a property's description and deprecation onto its parameter. */
function describe(param: ParameterObject, schema: JsonSchema | undefined): void {
  if (!schema) return;
  if (typeof schema.description === 'string') param.description = schema.description;
  if (schema.deprecated === true) param.deprecated = true;
  if (schema.examples === undefined && schema.example !== undefined) param.example = schema.example;
}
