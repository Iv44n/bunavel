import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();

const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`Chat gateway on ws://${server.hostname}:${server.port}/chat`);
