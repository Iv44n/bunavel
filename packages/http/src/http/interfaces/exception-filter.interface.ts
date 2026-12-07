import type { Context } from '../context';

export interface ExceptionFilter<E = unknown, C = Context> {
  catch(error: E, ctx: C): unknown;
}
