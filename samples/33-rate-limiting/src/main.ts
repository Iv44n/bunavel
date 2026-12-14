import { Bunavel } from 'bunavel';
import { AppModule, configureApp } from './app.module';

const app = configureApp(await Bunavel.create(AppModule.forRoot()));

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`Listening on ${server.url}`);
