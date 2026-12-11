import type { AnyExceptionFilter } from '../interfaces/enhancer-contexts.interface';
import type { Enhancer } from '../interfaces/enhancer.interface';
import type { ExceptionFilter } from '../interfaces/exception-filter.interface';
import { type EnhancerDecorator, enhancer } from './enhancer.decorator';

/** Exception filters: HTTP ones first (inline ones get typed arguments), then any context's. */
export function UseFilters(...filters: Enhancer<ExceptionFilter>[]): EnhancerDecorator;
export function UseFilters(...filters: Enhancer<AnyExceptionFilter>[]): EnhancerDecorator;

export function UseFilters(...filters: Enhancer<AnyExceptionFilter>[]): EnhancerDecorator {
  return enhancer('filter', filters);
}
