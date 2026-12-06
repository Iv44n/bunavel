import type { Class } from '@bunavel/core';
import type { ProcessorDef } from '../interfaces/decorator-metadata.interface';
import type { ProcessorOptions } from '../interfaces/processor-options.interface';
import { PROCESSOR } from '../queue.constants';
import type { QueueRef } from '../queue.types';
import { checkQueueName } from '../utils/check-queue-name.util';
import { queueNameOf } from '../utils/queue-name-of.util';

/**
 * Make a provider the consumer of a registered queue (Nest's `@Processor()`). Jobs go to
 * the `@Process(name)` method for their name, else to a `process(job)` method. Workers start
 * after bootstrap. A request-scoped or transient class gets a new instance per job.
 *
 *   @Processor(AudioQueue, { concurrency: 4 })
 *   class AudioConsumer {
 *     @Process('transcode') transcode(job: JobOf<typeof AudioQueue, 'transcode'>) {}
 *   }
 */
export function Processor(queue: QueueRef, options: ProcessorOptions = {}) {
  const name = queueNameOf(queue);
  checkQueueName(name, '@Processor');
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[PROCESSOR] = { queue: name, options } satisfies ProcessorDef;
  };
}
