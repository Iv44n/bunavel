import type { Context } from '../context';

export interface ExceptionFilter<E = unknown> {
  catch(error: E, ctx: Context): unknown;
}
