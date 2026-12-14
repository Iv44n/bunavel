// A CLI, not a server: the app boots without Bun.serve(), so this sample reads no PORT.
import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { runCommand } from './commands/run-command';

// logger: false keeps the framework's own lines out of the command's output.
await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });

try {
  console.log(runCommand(ctx, Bun.argv.slice(2)));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
// End of the block: `await using` calls ctx.close(), and NotesStore writes the file.
