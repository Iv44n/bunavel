import type { Context } from '../context';
import { getCatchTypes } from '../decorators/catch.decorator';
import type { ErrorMapper } from '../error-mapping/error-mapper.interface';
import { HttpException } from '../exceptions/http.exception';
import type { ExceptionFilter } from '../interfaces/exception-filter.interface';
import { toResponse } from './response';

// -------------------------------------------------------------------- errors

export function createErrorHandler(
  filters: ExceptionFilter[],
  onUnhandled: (error: unknown, ctx: Context) => void,
  mappers: readonly ErrorMapper[] = [],
): (error: unknown, ctx: Context) => Response | Promise<Response> {
  type Entry = { filter: ExceptionFilter; types: Function[] };
  const entries: Entry[] = filters.map((f) => ({
    filter: f,
    types: getCatchTypes(f.constructor),
  }));
  // Filter selection is cached per error constructor (Nest scans with instanceof every time).
  const cache = new Map<Function, Entry | null>();

  const select = (error: unknown): Entry | null => {
    if (entries.length === 0) return null;
    const ctor = typeof error === 'object' && error !== null ? error.constructor : Object;
    let hit = cache.get(ctor);
    if (hit === undefined) {
      hit =
        entries.find((e) => e.types.length === 0 || e.types.some((t) => error instanceof t)) ??
        null;
      cache.set(ctor, hit);
    }
    return hit;
  };

  /** The first mapper's HttpException, or undefined. A throwing mapper is itself unhandled. */
  const map = (error: unknown, ctx: Context): HttpException | undefined => {
    for (const mapper of mappers) {
      const mapped: unknown = mapper(error, ctx);
      // Anything but an HttpException (a plain Error, a Response) is ignored.
      if (mapped instanceof HttpException) return mapped;
    }
    return undefined;
  };

  const fallback = (error: unknown, ctx: Context): Response => {
    if (error instanceof HttpException) return error.toResponse();
    onUnhandled(error, ctx);
    return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
  };

  return (error, ctx) => {
    let entry = select(error);
    // Mappers run first, so filters that format HttpExceptions also see mapped errors. A filter
    // that names the error's type in @Catch(...) still receives the original.
    if (mappers.length > 0 && !(error instanceof HttpException) && !entry?.types.length) {
      let mapped: HttpException | undefined;
      try {
        mapped = map(error, ctx);
      } catch (e) {
        return fallback(e, ctx);
      }
      if (mapped !== undefined) {
        error = mapped;
        entry = select(mapped);
      }
    }
    if (!entry) return fallback(error, ctx);
    const filter = entry.filter;
    try {
      const out = filter.catch(error, ctx);
      if (out instanceof Promise)
        return out.then((v) => toResponse(v, ctx)).catch((e: unknown) => fallback(e, ctx));
      return toResponse(out, ctx);
    } catch (e) {
      return fallback(e, ctx);
    }
  };
}
