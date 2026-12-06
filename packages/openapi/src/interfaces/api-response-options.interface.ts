import type { JsonSchema, ResponseStatus, TypeSchema } from '../openapi.types';
import type { ExampleObject, HeaderObject } from './open-api-spec.interface';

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
