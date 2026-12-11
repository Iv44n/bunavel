import type { ParameterObject } from '../interfaces/open-api-spec.interface';
import type { JsonSchema } from '../openapi.types';

/** Lift a property's description and deprecation onto its parameter. */
export function describe(param: ParameterObject, schema: JsonSchema | undefined): void {
  if (!schema) return;

  if (typeof schema.description === 'string') param.description = schema.description;

  if (schema.deprecated === true) param.deprecated = true;

  if (schema.examples === undefined && schema.example !== undefined) param.example = schema.example;
}
