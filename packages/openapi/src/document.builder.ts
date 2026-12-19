import type { RouteDefinition } from '@bunavel/http';
import type { Pending, RouteLike } from './interfaces/document-builder.interface';
import type { OpenApiDocumentOptions } from './interfaces/openapi-document-options.interface';
import type {
  ComponentsObject,
  OpenApiDocument,
  PathItemObject,
  ReferenceObject,
  ResponseObject,
} from './interfaces/open-api-spec.interface';
import { OPENAPI_VERSION } from './openapi.constants';
import { OperationBuilder } from './operation.builder';
import { ParametersBuilder } from './parameters.builder';
import { RouteExplorer } from './route.explorer';
import { ResponsesBuilder } from './responses.builder';
import { SchemaObjectFactory } from './schema-object.factory';
import { SchemaRegistry } from './schema.registry';
import { SecurityBuilder } from './security.builder';
import { selectVersions } from './utils/select-versions.util';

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
  private readonly securityBuilder: SecurityBuilder;
  private readonly responses: Record<string, ResponseObject | ReferenceObject>;
  private readonly operations: OperationBuilder;

  constructor(private readonly options: OpenApiDocumentOptions) {
    this.registry = new SchemaRegistry(options.components?.schemas);
    this.securityBuilder = new SecurityBuilder(options);
    this.responses = { ...options.components?.responses };
    const schemas = new SchemaObjectFactory(this.registry, options);

    this.operations = new OperationBuilder(
      options,
      this.registry,
      this.responses,
      schemas,
      new ParametersBuilder(schemas),
      this.securityBuilder,
      new ResponsesBuilder(schemas),
    );
  }

  build(routes: readonly RouteDefinition[]): OpenApiDocument {
    const paths: Record<string, PathItemObject> = {};
    const pending: Pending[] = [];
    const explorer = new RouteExplorer();

    // Requests first, for every route: a named schema's input shape claims the plain name, and
    // an output that differs (zod closes objects and requires defaulted fields) gets 'Output'.
    for (const route of selectVersions(routes, this.options.version)) {
      const explored = explorer.explore(route, paths);

      if (!explored) continue;

      const { meta, path, method, params } = explored;
      const part = this.operations.request(route, meta, params);

      (paths[path] ??= {})[method] = part.op;
      pending.push(part);
    }

    for (const part of pending) this.operations.respond(part);

    for (const [path, item] of Object.entries(this.options.paths ?? {})) {
      paths[path] = { ...paths[path], ...item };
    }

    this.securityBuilder.defineUsedSchemes();

    const doc: OpenApiDocument = {
      openapi: OPENAPI_VERSION,
      info: { title: 'API', version: '1.0.0', ...this.options.info },
      ...(this.options.servers?.length ? { servers: this.options.servers } : {}),
      paths,
    };
    const components: ComponentsObject = { ...this.options.components };

    if (Object.keys(this.registry.schemas).length) components.schemas = this.registry.schemas;

    if (Object.keys(this.responses).length) components.responses = this.responses;

    if (Object.keys(this.securityBuilder.securitySchemes).length)
      components.securitySchemes = this.securityBuilder.securitySchemes;

    if (Object.keys(components).length) doc.components = components;

    const tags = [...(this.options.tags ?? [])];

    for (const name of this.operations.usedTags)
      if (!tags.some((t) => t.name === name)) tags.push({ name });

    if (tags.length) doc.tags = tags;

    if (this.options.externalDocs) doc.externalDocs = this.options.externalDocs;

    return doc;
  }
}
