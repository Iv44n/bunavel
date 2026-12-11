import type { Schematic } from '../interfaces/schematic.interface';
import { register, writeWithSpec } from './schematic.utils';

export const processorSchematic: Schematic = {
  name: 'processor',
  aliases: ['queue', 'job'],
  description: 'A typed BullMQ queue and its @Processor (bunavel/queue)',
  run(ctx) {
    const { kebab, pascal, camel } = ctx.names;
    const className = `${pascal}Processor`;
    const queue = `${pascal}Queue`;
    const path = writeWithSpec(
      ctx,
      'processor',
      `import { z } from 'zod';
import { Process, Processor, defineQueue, type JobOf } from 'bunavel/queue';

/** Job names and their data. Producers: \`inject(queueToken(${queue})).add('process', { id })\`. */
export const ${queue} = defineQueue('${kebab}', {
  process: z.object({ id: z.string() }),
});

@Processor(${queue})
export class ${className} {
  @Process('process')
  handle(job: JobOf<typeof ${queue}, 'process'>) {
    return { ${camel}: job.data.id };
  }
}
`,
      `import { describe, expect, test } from 'bun:test';
import { ${className} } from './${kebab}.processor';

describe('${className}', () => {
  test('handles a job', () => {
    const job = { data: { id: '1' } } as Parameters<${className}['handle']>[0];
    expect(new ${className}().handle(job)).toEqual({ ${camel}: '1' });
  });
});
`,
    );

    return {
      register: [register(className, path, 'providers')],
      notes: [
        `Register the queue next to it: imports: [QueueModule.forRoot({ connection: process.env.REDIS_URL }), QueueModule.registerQueue(${queue})] (from 'bunavel/queue').`,
      ],
    };
  },
};
