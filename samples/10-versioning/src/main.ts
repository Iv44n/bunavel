import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { parseVersioningType, setupApp } from './app.setup';

const type = parseVersioningType(process.env.VERSIONING ?? 'uri');
const app = setupApp(await Bunavel.create(AppModule), type);

app.enableShutdownHooks();

const server = await app.listen(Number(process.env.PORT ?? 3000));

console.table(app.routeList());
console.log(`Versioning (${type}) sample listening on ${server.url}`);
