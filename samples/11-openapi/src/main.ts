import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { setupApp } from './app.setup';

const app = setupApp(await Bunavel.create(AppModule));

app.enableShutdownHooks();

const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`API on ${server.url}, docs at ${new URL('/docs', server.url)}`);
