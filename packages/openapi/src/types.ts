import type { StandardSchemaV1 } from '@bunavel/core';

/**
 * Minimal copy of the Standard JSON Schema v1 interface (https://standardschema.dev/json-schema),
 * copied rather than depended on, as the spec recommends. Zod 4.2+ schemas, ArkType 2.1.28+ and
 * Valibot (through `toStandardJsonSchema()`) implement it.
 */
export interface StandardJSONSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardJSONSchemaV1.Props<Input, Output>;
}

export declare namespace StandardJSONSchemaV1 {
  interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
    readonly jsonSchema: Converter;
  }
  interface Converter {
    /** May throw if the schema (or the target) can't be represented. */
    readonly input: (options: Options) => Record<string, unknown>;
    readonly output: (options: Options) => Record<string, unknown>;
  }
  type Target = 'draft-2020-12' | 'draft-07' | 'openapi-3.0' | ({} & string);
  interface Options {
    readonly target: Target;
    readonly libraryOptions?: Record<string, unknown> | undefined;
  }
}

/** A JSON Schema (2020-12, the dialect OpenAPI 3.1 uses) as plain data. */
export type JsonSchema = Record<string, unknown>;

/** A schema given to the docs: a Standard Schema / Standard JSON Schema, or raw JSON Schema. */
export type SchemaLike = StandardSchemaV1 | StandardJSONSchemaV1 | JsonSchema;

/** Which side of the schema to describe: what a request sends, or what a response returns. */
export type SchemaIO = 'input' | 'output';

/**
 * Turns a schema into JSON Schema 2020-12 for libraries that don't implement Standard JSON
 * Schema. Return undefined to fall back to the built-in conversion.
 *
 *   schemaConverter: (schema) => (isValibot(schema) ? toJsonSchema(schema) : undefined)
 */
export type SchemaConverter = (
  schema: StandardSchemaV1 | StandardJSONSchemaV1,
  context: { io: SchemaIO },
) => JsonSchema | undefined;

// ------------------------------------------------------------ OpenAPI 3.1 objects

export interface InfoObject {
  title: string;
  version: string;
  summary?: string;
  description?: string;
  termsOfService?: string;
  contact?: { name?: string; url?: string; email?: string };
  license?: { name: string; identifier?: string; url?: string };
}

export interface ServerObject {
  url: string;
  description?: string;
  variables?: Record<string, { default: string; enum?: string[]; description?: string }>;
}

export interface TagObject {
  name: string;
  description?: string;
  externalDocs?: { url: string; description?: string };
}

export interface ReferenceObject {
  $ref: string;
  summary?: string;
  description?: string;
}

export interface ExampleObject {
  summary?: string;
  description?: string;
  value?: unknown;
  externalValue?: string;
}

export interface MediaTypeObject {
  schema?: JsonSchema;
  example?: unknown;
  examples?: Record<string, ExampleObject | ReferenceObject>;
}

export interface HeaderObject {
  description?: string;
  required?: boolean;
  deprecated?: boolean;
  schema?: JsonSchema;
}

export interface ParameterObject {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  description?: string;
  required?: boolean;
  deprecated?: boolean;
  schema?: JsonSchema;
  style?: string;
  explode?: boolean;
  example?: unknown;
  examples?: Record<string, ExampleObject | ReferenceObject>;
}

export interface RequestBodyObject {
  description?: string;
  required?: boolean;
  content: Record<string, MediaTypeObject>;
}

export interface ResponseObject {
  description: string;
  headers?: Record<string, HeaderObject | ReferenceObject>;
  content?: Record<string, MediaTypeObject>;
}

export type SecurityRequirementObject = Record<string, string[]>;

export type SecuritySchemeObject =
  | { type: 'http'; scheme: string; bearerFormat?: string; description?: string }
  | { type: 'apiKey'; name: string; in: 'query' | 'header' | 'cookie'; description?: string }
  | { type: 'mutualTLS'; description?: string }
  | { type: 'oauth2'; flows: Record<string, unknown>; description?: string }
  | { type: 'openIdConnect'; openIdConnectUrl: string; description?: string };

export interface OperationObject {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  deprecated?: boolean;
  parameters?: Array<ParameterObject | ReferenceObject>;
  requestBody?: RequestBodyObject | ReferenceObject;
  responses: Record<string, ResponseObject | ReferenceObject>;
  security?: SecurityRequirementObject[];
  servers?: ServerObject[];
  externalDocs?: { url: string; description?: string };
  /** Specification extensions (`x-...`). */
  [extension: `x-${string}`]: unknown;
}

export type PathItemMethod = 'get' | 'put' | 'post' | 'delete' | 'options' | 'head' | 'patch';

export type PathItemObject = { [M in PathItemMethod]?: OperationObject } & {
  summary?: string;
  description?: string;
  parameters?: Array<ParameterObject | ReferenceObject>;
  servers?: ServerObject[];
};

export interface ComponentsObject {
  schemas?: Record<string, JsonSchema>;
  responses?: Record<string, ResponseObject | ReferenceObject>;
  parameters?: Record<string, ParameterObject | ReferenceObject>;
  requestBodies?: Record<string, RequestBodyObject | ReferenceObject>;
  headers?: Record<string, HeaderObject | ReferenceObject>;
  securitySchemes?: Record<string, SecuritySchemeObject | ReferenceObject>;
  examples?: Record<string, ExampleObject | ReferenceObject>;
}

export interface OpenApiDocument {
  openapi: string;
  info: InfoObject;
  jsonSchemaDialect?: string;
  servers?: ServerObject[];
  paths: Record<string, PathItemObject>;
  components?: ComponentsObject;
  security?: SecurityRequirementObject[];
  tags?: TagObject[];
  externalDocs?: { url: string; description?: string };
  [extension: `x-${string}`]: unknown;
}
