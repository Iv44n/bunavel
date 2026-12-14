import { Bunavel } from 'bunavel';
import { Logger } from 'bunavel/logger';
import { AppModule } from './app.module';

// LOG_FORMAT=json for JSON lines; otherwise pretty on a terminal and in development.
const format = process.env.LOG_FORMAT === 'json' ? 'json' : 'auto';
const app = await Bunavel.create(AppModule.forRoot({ logger: { format } }));

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

app.get(Logger).child('bootstrap').info('sample-44-logging listening', { url: server.url.href });
