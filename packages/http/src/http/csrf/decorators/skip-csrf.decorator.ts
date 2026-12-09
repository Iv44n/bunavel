import { enhancer, type EnhancerDecorator } from '../../decorators/enhancer.decorator';
import { SKIP_CSRF } from '../csrf.constants';

/**
 * Leave a controller or route out of CSRF protection: a webhook with its own signature, an
 * endpoint only called with a bearer token. `@SkipCsrf(false)` on a method undoes its
 * controller's.
 */
export function SkipCsrf(skip = true): EnhancerDecorator {
  return enhancer('metadata', [[SKIP_CSRF, skip]]);
}
