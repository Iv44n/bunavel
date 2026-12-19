// What `bunavel repl` runs by default here (test/repl-cli.test.ts): a script that starts the
// REPL itself, with options and extra globals.
import { repl } from 'bunavel/repl';
import { AppModule, UsersService } from './app.module';

console.log('from repl.ts');
await repl(AppModule, { historyFile: false, context: { UsersService } });
