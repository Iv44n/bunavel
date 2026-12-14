import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

// On SIGTERM/SIGINT, jobs stop and running ones finish before the app closes.
app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`sample-37-scheduling listening on ${server.url}`);
