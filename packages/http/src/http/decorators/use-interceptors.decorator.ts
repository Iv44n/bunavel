import type { Enhancer } from '../interfaces/enhancer.interface';
import type { Interceptor } from '../interfaces/interceptor.interface';
import { enhancer } from './enhancer.decorator';

export const UseInterceptors = (...interceptors: Enhancer<Interceptor>[]) =>
  enhancer('interceptor', interceptors);
