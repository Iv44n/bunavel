import type { RouteSchemas } from '../../interfaces/route-schemas.interface';
import type { ResponseSchema } from '../interfaces/response-schemas.interface';
import { SERIALIZE_CONTROLLER, SERIALIZE_METHOD } from '../serialize.constants';

/**
 * The response schema that shapes what a route sends, for documentation: the route's own
 * `response` (it runs last), else the outermost `@Serialize()`: the controller's, else the
 * method's. Undefined for an @Sse() route, which streams events rather than a body.
 */
export function responseSchemaOf(route: {
  schemas: RouteSchemas | undefined;
  metadata: ReadonlyMap<unknown, unknown>;
  sse?: boolean | undefined;
}): ResponseSchema | undefined {
  if (route.sse === true) return undefined;

  return (route.schemas?.response ??
    route.metadata.get(SERIALIZE_CONTROLLER) ??
    route.metadata.get(SERIALIZE_METHOD)) as ResponseSchema | undefined;
}
