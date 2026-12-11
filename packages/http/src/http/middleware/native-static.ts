import type { MiddlewareFunction } from './middleware.interface';

/**
 * What a middleware does to a static file's response, when that is no more than adding fixed
 * headers (security headers, a fixed CORS origin) or nothing at all (compression that leaves
 * static files alone). Files under such app.use() middleware can still be served by Bun
 * natively: they carry `headers` instead of running the middleware.
 * @internal
 */
export interface NativeStaticEffect {
  headers: Readonly<Record<string, string>>;
}

const NATIVE_STATIC: unique symbol = Symbol.for('bunavel:native-static');

type Marked = MiddlewareFunction & { [NATIVE_STATIC]?: NativeStaticEffect };

/** Declares `fn`'s effect on static files (see NativeStaticEffect). @internal */
export function markNativeStatic<T extends MiddlewareFunction>(
  fn: T,
  effect: NativeStaticEffect,
): T {
  (fn as Marked)[NATIVE_STATIC] = effect;

  return fn;
}

/** The effect `fn` declared, or undefined when it must run on every static file. @internal */
export function nativeStaticEffect(fn: MiddlewareFunction): NativeStaticEffect | undefined {
  return (fn as Marked)[NATIVE_STATIC];
}
