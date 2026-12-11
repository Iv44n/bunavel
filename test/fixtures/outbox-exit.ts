// Run by test/outbox.test.ts in a child process: a relay-only worker (init() without
// listen()). With OUTBOX_EXIT_MODE=stay it must keep running on its poll timer; with
// `close` it must exit by itself after app.close().
import { SQL } from 'bun';
import { Bunavel, Module } from 'bunavel';
import { Outbox, OutboxModule, type OutboxMessage } from 'bunavel/outbox';

const mode = process.env.OUTBOX_EXIT_MODE;
const sql = new SQL(':memory:');
const published: string[] = [];
const quiet = { debug() {}, warn() {}, error() {} };

@Module({
  imports: [
    OutboxModule.forRoot({
      sql,
      logger: quiet,
      publishers: { fn: (m: OutboxMessage) => void published.push(m.id) },
      relay: { pollInterval: 50 },
    }),
  ],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();
console.log('booted');

if (mode === 'stay') {
  // Added after a delay, without notify(): only a live poll timer publishes it.
  setTimeout(async () => {
    const outbox = app.get(Outbox);

    await sql.begin((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
  }, 200).unref();
  const check = setInterval(() => {
    if (published.length > 0) console.log('published');
  }, 25);

  check.unref();
} else {
  await app.close();
  await sql.close();
  console.log('closed');
}
