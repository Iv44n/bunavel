import type { ApiParameterOptions } from '../interfaces/api-parameter-options.interface';
import { add } from './helpers';

/** Describe (or add) a request header. */
export const ApiHeader = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'header' } });
