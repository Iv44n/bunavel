import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();

const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`Users API on ${server.url} (Inngest endpoint: ${server.url}api/inngest)`);
