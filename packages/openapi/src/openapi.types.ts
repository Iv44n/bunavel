import type { StandardSchemaV1 } from '@bunavel/core';
import type { StandardJSONSchemaV1 } from './interfaces/standard-json-schema.interface';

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

/** A route-declared or decorator-declared schema: Standard Schema, or Standard JSON Schema. */
export type TypeSchema = StandardSchemaV1 | StandardJSONSchemaV1;

export type ResponseStatus = number | 'default' | '1XX' | '2XX' | '3XX' | '4XX' | '5XX';
