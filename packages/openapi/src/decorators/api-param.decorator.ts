import type { ApiParameterOptions } from '../interfaces/api-parameter-options.interface';
import { add } from './helpers';

/** Describe (or add) a path parameter. */
export const ApiParam = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'path' } });
