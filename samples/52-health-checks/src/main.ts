import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule.forRoot());

// Needed for readiness to flip to `shutting_down` on SIGTERM.
app.enableShutdownHooks();

const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`Health checks on ${server.url}health/ready`);
