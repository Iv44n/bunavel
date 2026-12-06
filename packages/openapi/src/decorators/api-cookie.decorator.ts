import type { ApiParameterOptions } from '../interfaces/api-parameter-options.interface';
import { add } from './helpers';

/** Describe (or add) a cookie parameter. */
export const ApiCookie = (options: ApiParameterOptions) =>
  add({ kind: 'parameter', value: { ...options, in: 'cookie' } });
