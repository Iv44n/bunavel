import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();

// PORT=0 picks a free port; the line below says which.
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`Quotes API on ${server.url}`);
