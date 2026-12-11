import { enhancer, type EnhancerDecorator } from '../../decorators/enhancer.decorator';
import { CORS_OPTIONS } from '../cors.constants';
import { corsPolicy } from '../cors-policy';
import type { CorsOptions } from '../interfaces/cors-options.interface';

/**
 * CORS settings for a controller or route, over those of the cors() middleware
 * (`app.enableCors()`): the fields given replace its options, the rest are kept. `@Cors(false)`
 * turns CORS off there. Preflights for the route use them too.
 *
 *   @Cors({ origin: 'https://partner.example.com', credentials: true })
 *   @Get('/partner/feed') feed() {}
 */
export function Cors(options: CorsOptions | false): EnhancerDecorator {
  const value: CorsOptions = options === false ? { origin: false } : options;

  // Checked alone now; merged with the middleware's options, and checked again, when the routes
  // compile (an origin of '*' there with credentials here fails the boot then).
  if (options !== false) corsPolicy({ origin: true, ...options }, '@Cors()');

  return enhancer('metadata', [[CORS_OPTIONS, value]]);
}
