import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`sample-27-redis-pubsub listening on ${server.url}`);
