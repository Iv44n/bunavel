import { type ResponseSchema, type RouteDefinition, responseSchemaOf } from '@bunavel/http';
import type { OpenApiEntry } from './interfaces/openapi-meta.interface';
import type { OperationObject, ResponseObject } from './interfaces/open-api-spec.interface';
import type { TypeSchema } from './openapi.types';
import type { SchemaObjectFactory } from './schema-object.factory';
import { content } from './utils/content.util';
import { isStandard } from './utils/is-standard.util';
import { statusDescription } from './utils/status-description.util';
import { warn } from './utils/warn.util';

/** 2xx statuses that send a body: what a route's single response schema covers. */
const withBody = (code: string) => /^2\d\d$/.test(code) && code !== '204' && code !== '205';

/**
 * An operation's documented responses: `@ApiResponse()` and friends, then the bodies of the
 * route's response schema (its `response`, or `@Serialize()`) by status.
 */
export class ResponsesBuilder {
  constructor(private readonly schemas: SchemaObjectFactory) {}

  build(
    route: RouteDefinition,
    meta: OpenApiEntry[],
    op: OperationObject,
    hint: string,
    label: string,
  ): void {
    // The schema each status's decorator documented, to compare with the route's.
    const declared = new Map<string, unknown>();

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

      // A later decorator for the status without a schema replaces an earlier one's.
      if (source) declared.set(code, source);
      else declared.delete(code);

      if (headers) res.headers = headers;

      op.responses[code] = res;
    }

    const spec = responseSchemaOf(route);

    if (spec) this.fromRoute(spec, op, declared, hint, label);
  }

  /**
   * The route's response schemas, by status. A single schema documents every 2xx-with-body
   * status the decorators list, else 200. A status a decorator gave its own schema keeps it.
   */
  private fromRoute(
    spec: ResponseSchema,
    op: OperationObject,
    declared: Map<string, unknown>,
    hint: string,
    label: string,
  ): void {
    let entries: Array<[string, TypeSchema]>;

    if (isStandard(spec)) {
      const codes = Object.keys(op.responses).filter(withBody);

      entries = (codes.length ? codes : ['200']).map((code) => [code, spec]);
    } else {
      entries = Object.entries(spec).flatMap(([code, s]) =>
        s ? [[code, s] as [string, TypeSchema]] : [],
      );
    }

    for (const [code, schema] of entries) {
      if (declared.has(code)) {
        if (declared.get(code) !== schema)
          warn(
            `${label}: @ApiResponse(${code}) documents another schema than the route's response schema; documented as the decorator says`,
          );

        continue;
      }

      const json = this.schemas.schema(
        schema,
        'output',
        `${hint}Response${code}`,
        `${label} response ${code}`,
      );
      const existing = op.responses[code] as ResponseObject | undefined;
      const res: ResponseObject = existing ?? { description: statusDescription(code) };

      // A decorator without a schema (a description, a content type, examples) keeps its parts.
      if (res.content) for (const media of Object.values(res.content)) media.schema = json;
      else res.content = content(json, undefined, undefined, undefined, undefined);

      op.responses[code] = res;
    }
  }
}
