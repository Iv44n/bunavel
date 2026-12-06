import type { JsonSchema, TypeSchema } from '../openapi.types';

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
