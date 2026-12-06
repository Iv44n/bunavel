import type { Enhancer } from '../interfaces/enhancer.interface';
import type { ExceptionFilter } from '../interfaces/exception-filter.interface';
import { enhancer } from './enhancer.decorator';

export const UseFilters = (...filters: Enhancer<ExceptionFilter>[]) => enhancer('filter', filters);
