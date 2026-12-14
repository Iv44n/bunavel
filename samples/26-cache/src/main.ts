import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

// REDIS_URL set: the cache is in Redis. Unset: in process memory.
const redisUrl = process.env.REDIS_URL;
const app = await Bunavel.create(AppModule.forRoot({ redisUrl }));

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`sample-26-cache listening on ${server.url} (cache: ${redisUrl ? 'redis' : 'memory'})`);
