import type { BulkheadOptions } from '../interfaces/bulkhead-options.interface';
import type { ResilienceDecorator } from '../interfaces/resilience-decorator.interface';
import { resolveBulkhead } from '../utils/resolve-bulkhead';
import { decorator } from './resilience.wrapper';

/** Cap concurrent calls (Nest's `@Bulkhead()`); the rest queue or fail with BulkheadFullError (503). */
export function Bulkhead(options: BulkheadOptions | false = {}): ResilienceDecorator {
  if (options !== false) resolveBulkhead(options, {}, 'x', '@Bulkhead');
  return decorator('bulkhead', options);
}
