import type { JobSchemas, QueueDefinition } from './interfaces/queue-definition.interface';
import { checkQueueName } from './utils/check-queue-name.util';
import { isStandardSchema } from './utils/is-standard-schema.util';

/**
 * Declare a queue's job names and the schema of each one's data, once. Register it with
 * `QueueModule.registerQueue(AudioQueue)`, inject it with `inject(queueToken(AudioQueue))`,
 * and consume it with `@Processor(AudioQueue)`.
 *
 *   export const AudioQueue = defineQueue('audio', {
 *     transcode: z.object({ file: z.string(), bitrate: z.number().default(128) }),
 *   });
 */
export function defineQueue<const Name extends string, const Jobs extends JobSchemas>(
  name: Name,
  jobs: Jobs,
): QueueDefinition<Name, Jobs> {
  checkQueueName(name, 'defineQueue');

  for (const [job, schema] of Object.entries(jobs)) {
    if (!isStandardSchema(schema))
      throw new TypeError(
        `defineQueue('${name}'): job "${job}" needs a Standard Schema (zod, valibot, arktype...)`,
      );
  }

  return Object.freeze({ name, jobs });
}
