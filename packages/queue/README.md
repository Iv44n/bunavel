# @bunavel/queue

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Background jobs on BullMQ: `QueueModule`, `@Processor`, typed jobs and job schedulers, running on Bun's native Redis client.

## Install

```sh
bun add bunavel bullmq ioredis
```

`bunavel` re-exports it as `bunavel/queue`. Queues and flow producers use Bun's Redis client through `bullmq`; workers and queue events use `ioredis`, so both are needed.

## Example

```ts
import { Module, inject } from 'bunavel';
import { QueueModule, defineQueue, queueToken } from 'bunavel/queue';
import { z } from 'zod';

export const AudioQueue = defineQueue('audio', {
  transcode: z.object({ file: z.string(), bitrate: z.number().default(128) }),
  thumbnail: z.object({ at: z.number() }),
});

@Module({
  imports: [
    QueueModule.forRoot({ connection: process.env.REDIS_URL, defaultJobOptions: { attempts: 3 } }),
    QueueModule.registerQueue(AudioQueue),
  ],
})
export class AudioModule {}

export class UploadsService {
  private readonly audio = inject(queueToken(AudioQueue));

  uploaded(file: string) {
    return this.audio.add('transcode', { file }, { delay: 1000 });
  }
}
```

## Documentation

- [/docs/application/queues](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/queues.mdx)

## License

MIT
