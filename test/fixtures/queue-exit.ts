// Run by test/queue.test.ts in a child process: after app.close() cuts a running job, the
// process must exit by itself once the job's handler finishes, with no connection left.
import { RedisClient } from 'bun';
import { Bunavel, Module } from 'bunavel';
import { Processor, QueueModule, queueToken } from 'bunavel/queue';

const url = process.env.QUEUE_EXIT_REDIS_URL!;
const prefix = process.env.QUEUE_EXIT_PREFIX!;
const client = process.env.QUEUE_EXIT_CLIENT === 'bun' ? 'bun' : undefined;
const log: string[] = [];

@Processor('cut')
class Slow {
  async process() {
    log.push('start');
    await Bun.sleep(800);
    log.push('end');
  }
}

@Module({
  imports: [
    QueueModule.forRoot({
      connection: url,
      prefix,
      client,
      shutdownTimeout: 100,
      logger: { warn: () => {}, error: () => {} },
    }),
    QueueModule.registerQueue({ name: 'cut' }),
  ],
  providers: [Slow],
})
class M {}

const admin = new RedisClient(url);
// BullMQ names its connections after the prefix and queue.
const ours = async () =>
  ((await admin.send('CLIENT', ['LIST'])) as string)
    .split('\n')
    .filter((line) => line.includes(`name=${prefix}`)).length;

const app = await Bunavel.create(M);

await app.init();
await app.get(queueToken('cut')).add('x', {});

while (!log.includes('start')) await Bun.sleep(10);

const running = await ours();

await app.close();

while (!log.includes('end')) await Bun.sleep(10);

await Bun.sleep(500);
console.log(JSON.stringify({ running, after: await ours(), log }));
admin.close();
// No process.exit(): the test checks that nothing keeps the process alive.
