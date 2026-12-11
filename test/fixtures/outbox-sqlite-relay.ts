// Run by test/outbox.test.ts in a child process: a second relay on the same SQLite file.
// (Two clients on one file in one process would block each other: Bun runs SQLite
// statements on the JS thread, so a busy wait stops the lock holder from committing.)
// Drains until three idle rounds and prints the ids it published as JSON.
import { SQL } from 'bun';
import { Bunavel, Module } from 'bunavel';
import { OutboxModule, OutboxRelay, type OutboxMessage } from 'bunavel/outbox';

const sql = new SQL(`sqlite://${process.env.OUTBOX_SQLITE_PATH!}`);
const ids: string[] = [];
const quiet = { debug() {}, warn() {}, error() {} };

@Module({
  imports: [
    OutboxModule.forRoot({
      sql,
      logger: quiet,
      ensureSchema: false,
      publishers: { fn: (m: OutboxMessage) => void ids.push(m.id) },
      relay: { enabled: false, batchSize: 7 },
    }),
  ],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();
const relay = app.get(OutboxRelay);

for (let idle = 0; idle < 3;) {
  const { claimed } = await relay.runOnce();

  idle = claimed ? 0 : idle + 1;
  await Bun.sleep(1);
}

await app.close();
await sql.close();
console.log(JSON.stringify(ids));
