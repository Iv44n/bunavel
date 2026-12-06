import type { ApiParameterOptions } from '../interfaces/api-parameter-options.interface';
import { add } from './helpers';

/** Describe (or add) a query parameter. */
export const ApiQuery = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'query' } });
