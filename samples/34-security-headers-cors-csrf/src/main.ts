import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { configureSecurity } from './security';

const app = configureSecurity(await Bunavel.create(AppModule));

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`Listening on ${server.url}`);
