import type { JsonSchema, TypeSchema } from '../openapi.types';
import type { ExampleObject } from './open-api-spec.interface';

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
