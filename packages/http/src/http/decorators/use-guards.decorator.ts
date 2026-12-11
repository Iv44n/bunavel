import type { CanActivate } from '../interfaces/can-activate.interface';
import type { AnyGuard } from '../interfaces/enhancer-contexts.interface';
import type { Enhancer } from '../interfaces/enhancer.interface';
import { type EnhancerDecorator, enhancer } from './enhancer.decorator';

/**
 * Guards for a controller or handler. HTTP guards first, so an inline guard's `ctx` is typed
 * as the HTTP Context; then guards for any registered context (`CanActivate<RpcContext>`).
 */
export function UseGuards(...guards: Enhancer<CanActivate>[]): EnhancerDecorator;
export function UseGuards(...guards: Enhancer<AnyGuard>[]): EnhancerDecorator;

export function UseGuards(...guards: Enhancer<AnyGuard>[]): EnhancerDecorator {
  return enhancer('guard', guards);
}
