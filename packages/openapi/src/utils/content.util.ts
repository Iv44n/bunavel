import type { MediaTypeObject } from '../interfaces/open-api-spec.interface';
import type { JsonSchema } from '../openapi.types';
import { contentTypes } from './content-types.util';

/** One media type object per content type (default 'application/json'). */
export function content(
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
