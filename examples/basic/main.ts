import { Bunavel } from 'bunavel';
import { AppModule } from './app';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.table(app.routeList());
console.log(`bunavel listening on ${server.url}`);
