import { CANCEL_ON_DISCONNECT } from '../http.constants';
import { enhancer, type EnhancerDecorator } from './enhancer.decorator';

/**
 * When the client goes away (or the transport cancels the call), the outermost interceptor's
 * `next()` rejects at once instead of waiting for the handler, so after-steps (logging,
 * metrics) run straight away. Off by default: then nothing listens for the disconnect while
 * the chain runs, and the handler stops at its next checkpoint as usual (`ctx.signal` aborts
 * whenever it is read). On a controller or a method (the method wins); the app-wide default
 * is `app.cancelOnDisconnect()` (`cancelOnDisconnect` in a microservice's options).
 */
export function CancelOnDisconnect(enabled = true): EnhancerDecorator {
  return enhancer('metadata', [[CANCEL_ON_DISCONNECT, enabled]]);
}

/** @internal The route's setting, else the app's. */
export function cancelsOnDisconnect(
  metadata: ReadonlyMap<unknown, unknown>,
  appDefault: boolean | undefined,
): boolean {
  const own = metadata.get(CANCEL_ON_DISCONNECT);

  return typeof own === 'boolean' ? own : appDefault === true;
}
