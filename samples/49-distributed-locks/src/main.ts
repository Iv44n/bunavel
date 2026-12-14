import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

// DATABASE_URL set: leases in Postgres. REDIS_URL: in Redis. Neither: in this process's memory.
const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const port = Number(process.env.PORT ?? 3000);
const instanceId = process.env.INSTANCE_ID ?? `instance-${port}`;
const app = await Bunavel.create(AppModule.forRoot({ instanceId, databaseUrl, redisUrl }));

app.enableShutdownHooks();

const server = await app.listen(port);
const store = databaseUrl ? 'postgres' : redisUrl ? 'redis' : 'memory';

console.log(`${instanceId} on ${server.url} (locks: ${store})`);
