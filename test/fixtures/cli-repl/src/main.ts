// The entry `bunavel start` would run; `bunavel repl` looks for repl.ts and app.module.ts next to it.
import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

await app.listen();
