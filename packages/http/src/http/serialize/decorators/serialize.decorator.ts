import { ownList } from '@bunavel/core/internal';
import {
  enhancer,
  type EnhancerDecorator,
  type EnhancerDef,
} from '../../decorators/enhancer.decorator';
import { ENHANCERS } from '../../http.constants';
import type { ResponseSchema } from '../interfaces/response-schemas.interface';
import { SERIALIZE_CONTROLLER, SERIALIZE_METHOD } from '../serialize.constants';
import { SerializeInterceptor } from '../serialize.interceptor';

/**
 * Shape what a controller's routes (or one route) return with a response schema, as an
 * interceptor: it runs where `@UseInterceptors()` at the same place would, so interceptors
 * declared before it (global, then controller) see the serialized value.
 *
 *   @Serialize(PublicUser)          // every 2xx with a body
 *   @Serialize({ 200: PublicUser, 201: CreatedUser })
 *
 * A route's own `response` schema runs after every interceptor, on what is finally sent.
 */
export function Serialize(schema: ResponseSchema): EnhancerDecorator {
  return (target, ctx) => {
    const where = `@Serialize() on ${String(ctx.name)}`;
    const key = ctx.kind === 'class' ? SERIALIZE_CONTROLLER : SERIALIZE_METHOD;
    const own = ctx.kind === 'class' ? undefined : ctx.name;
    // Interceptors at one place run in the order they were added, the first outermost (the
    // decorator nearest the method is added first): only that one's schema is what is sent.
    const outermost = !ownList<EnhancerDef>(ctx.metadata, ENHANCERS).some(
      (d) => d.kind === 'metadata' && d.key === own && d.items.some((i) => isEntryOf(i, key)),
    );

    enhancer('interceptor', [new SerializeInterceptor(schema, where)])(target, ctx);

    if (outermost) enhancer('metadata', [[key, schema]])(target, ctx);
  };
}

const isEntryOf = (item: unknown, key: symbol): boolean => Array.isArray(item) && item[0] === key;
