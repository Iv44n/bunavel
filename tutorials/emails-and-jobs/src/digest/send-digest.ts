// `bun run digest [YYYY-MM-DD]`: queues a day's digest now (default: yesterday, UTC). The
// running app's workers send it. This process only adds the job: no workers, no cron.
import { Bunavel, Module } from 'bunavel';
import { QueueModule } from 'bunavel/queue';
import { z } from 'zod';
import { appConfig } from '../config';
import { DigestQueue, digestJobOptions } from './digest.queue';
import { DigestScheduler } from './digest.scheduler';
import { previousDay } from './utils/days.util';

const config = appConfig();
const day = z.iso.date().parse(process.argv[2] ?? previousDay(new Date()));

@Module({
  imports: [
    QueueModule.forRoot({ connection: config.redisUrl, prefix: config.queuePrefix }),
    QueueModule.registerQueue({ ...DigestQueue, defaultJobOptions: digestJobOptions }),
  ],
  providers: [DigestScheduler],
})
class SendDigestModule {}

const app = await Bunavel.createApplicationContext(SendDigestModule);
const { jobId, added, state } = await app.get(DigestScheduler).plan(day);

console.log(
  added
    ? `Queued the digest for ${day} (job ${jobId})`
    : `The digest for ${day} was queued before (job ${jobId}, ${state}); nothing added`,
);
await app.close();
