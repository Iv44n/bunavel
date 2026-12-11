import type { RouteDefinition } from '@bunavel/http';
import type { ApiParameterOptions } from './interfaces/api-parameter-options.interface';
import type { PathParam } from './interfaces/document-builder.interface';
import type { OpenApiEntry } from './interfaces/openapi-meta.interface';
import type { ParameterObject } from './interfaces/open-api-spec.interface';
import { IGNORED_HEADERS } from './openapi.constants';
import type { SchemaObjectFactory } from './schema-object.factory';
import { describe } from './utils/describe.util';
import { pascal } from './utils/pascal.util';
import { warn } from './utils/warn.util';

/** An operation's parameters: path, query and header schemas, plus @ApiParam() and friends. */
export class ParametersBuilder {
  constructor(private readonly schemas: SchemaObjectFactory) {}

  parameters(
    route: RouteDefinition,
    meta: OpenApiEntry[],
    pathParams: PathParam[],
    hint: string,
    label: string,
  ): ParameterObject[] {
    const out: ParameterObject[] = [];
    const schemas = route.schemas;

    const pathProps = schemas?.params
      ? this.schemas.properties(schemas.params, `${hint}Params`, `${label} params`)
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
      const props = this.schemas.properties(schemas.query, `${hint}Query`, `${label} query`);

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
      const props = this.schemas.properties(schemas.headers, `${hint}Headers`, `${label} headers`);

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
      param.schema = this.schemas.schema(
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
}
