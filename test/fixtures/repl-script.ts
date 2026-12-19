// Run by test/repl.test.ts with input piped in: a REPL on the fixture app, as a user's repl.ts
// would start it.
import { repl } from 'bunavel/repl';
import { AppModule, GREETING, RequestCounter, UsersModule, UsersService } from './repl-app';

await repl(AppModule, {
  historyFile: false,
  context: { UsersService, RequestCounter, UsersModule, GREETING },
});
console.log('repl() resolved');
