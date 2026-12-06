import type { CanActivate } from '../interfaces/can-activate.interface';
import type { Enhancer } from '../interfaces/enhancer.interface';
import { enhancer } from './enhancer.decorator';

export const UseGuards = (...guards: Enhancer<CanActivate>[]) => enhancer('guard', guards);
