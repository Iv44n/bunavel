import { Bunavel } from 'bunavel';
import { QueueStatus } from 'bunavel/queue';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule.forRoot({ redisUrl: process.env.REDIS_URL }));

// Job counts and recent failures per queue, as JSON. Mounts skip guards: protect it in production.
app.mount('/admin/queues', app.get(QueueStatus).fetch);
app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`sample-36-queues listening on ${server.url}`);
