import type { Inngest as SdkInngest } from 'inngest';
import type { InngestTriggers } from '../inngest.types';

/**
 * `createFunction()`'s options (`id`, `name`, `concurrency`, `throttle`, `debounce`,
 * `rateLimit`, `retries`, `priority`, `batchEvents`, `cancelOn`, `timeouts`, `onFailure`...),
 * with `triggers` typed for the handler.
 */
export type InngestFunctionConfig<T extends InngestTriggers = InngestTriggers> = Omit<
  Parameters<SdkInngest['createFunction']>[0],
  'triggers'
> & { id: string; triggers?: T };
