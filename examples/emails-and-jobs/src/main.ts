import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { appConfig, mailTransport } from './config';

const config = appConfig();
const transport = mailTransport(config);
const app = await Bunavel.create(AppModule.forRoot({ ...config, transport }));

app.enableShutdownHooks();
const server = await app.listen(config.port);

console.log(`Listening on ${server.url} (mail: ${transport.name})`);
