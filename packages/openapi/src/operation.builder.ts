import type { RouteDefinition } from '@bunavel/http';
import type { PathParam, Pending } from './interfaces/document-builder.interface';
import type { OpenApiEntry, OpenApiMeta } from './interfaces/openapi-meta.interface';
import type { OpenApiDocumentOptions } from './interfaces/openapi-document-options.interface';
import type {
  OperationObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
} from './interfaces/open-api-spec.interface';
import type { JsonSchema } from './openapi.types';
import type { ParametersBuilder } from './parameters.builder';
import type { SchemaObjectFactory } from './schema-object.factory';
import type { SchemaRegistry } from './schema.registry';
import type { SecurityBuilder } from './security.builder';
import { content } from './utils/content.util';
import { isPublic } from './utils/is-public.util';
import { isSuccess } from './utils/is-success.util';
import { pascal } from './utils/pascal.util';
import { statusDescription } from './utils/status-description.util';
import { warn } from './utils/warn.util';

/** One operation per route: identity, parameters, request body, responses and security. */
export class OperationBuilder {
  private readonly operationIds = new Set<string>();
  readonly usedTags: string[] = [];

  constructor(
    private readonly options: OpenApiDocumentOptions,
    private readonly registry: SchemaRegistry,
    private readonly responses: Record<string, ResponseObject | ReferenceObject>,
    private readonly schemas: SchemaObjectFactory,
    private readonly parametersBuilder: ParametersBuilder,
    private readonly securityBuilder: SecurityBuilder,
  ) {}

  /** An operation's identity, parameters and request body. */
  request(route: RouteDefinition, meta: OpenApiEntry[], pathParams: PathParam[]): Pending {
    const controller = route.controller!.name;
    const label = `${route.method} ${route.path}`;
    const declared = Object.assign(
      {},
      ...meta.flatMap((m) => (m.kind === 'operation' ? [m.value] : [])),
    ) as Extract<OpenApiMeta, { kind: 'operation' }>['value'];

    const op: OperationObject = { responses: {} };
    let operationId =
      declared.operationId ??
      this.options.operationIdFactory?.(controller, route.handler, route.method, route.version) ??
      `${controller}_${route.handler}${route.version === undefined ? '' : `_v${route.version.replaceAll(/\W/g, '_')}`}`;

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

    const parameters = this.parametersBuilder.parameters(route, meta, pathParams, hint, label);

    if (parameters.length) op.parameters = parameters;

    const body = this.requestBody(route, meta, hint, label);

    if (body) op.requestBody = body;

    return { route, meta, op, hint, label };
  }

  /** An operation's responses and security. */
  respond({ route, meta, op, hint, label }: Pending): void {
    for (const m of meta) {
      if (m.kind !== 'response') continue;

      const { status = 200, description, type, schema, isArray, contentType, headers } = m.value;
      const code = String(status);
      const res: ResponseObject = { description: description ?? statusDescription(code) };
      const source = type ?? schema;

      if (source || contentType || m.value.example !== undefined || m.value.examples) {
        const json = source
          ? this.schemas.schema(
              source,
              'output',
              `${hint}Response${code}`,
              `${label} response ${code}`,
            )
          : undefined;

        res.content = content(json, isArray, contentType, m.value.example, m.value.examples);
      }

      if (headers) res.headers = headers;

      op.responses[code] = res;
    }

    if (!Object.keys(op.responses).some(isSuccess)) {
      op.responses['200'] = { description: statusDescription('200') };
    }

    const security = this.securityBuilder.security(route, meta);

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

    const json = source
      ? this.schemas.schema(source, 'input', `${hint}Body`, `${label} body`)
      : undefined;
    const body: RequestBodyObject = {
      required: declared.required ?? true,
      content: content(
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
}
