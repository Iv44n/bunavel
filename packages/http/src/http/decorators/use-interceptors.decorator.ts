import type { AnyInterceptor } from '../interfaces/enhancer-contexts.interface';
import type { Enhancer } from '../interfaces/enhancer.interface';
import type { Interceptor } from '../interfaces/interceptor.interface';
import { type EnhancerDecorator, enhancer } from './enhancer.decorator';

/** Interceptors: HTTP ones first (inline ones get a typed `ctx`), then any registered context's. */
export function UseInterceptors(...interceptors: Enhancer<Interceptor>[]): EnhancerDecorator;
export function UseInterceptors(...interceptors: Enhancer<AnyInterceptor>[]): EnhancerDecorator;

export function UseInterceptors(...interceptors: Enhancer<AnyInterceptor>[]): EnhancerDecorator {
  return enhancer('interceptor', interceptors);
}
