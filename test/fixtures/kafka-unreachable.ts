/**
 * Starts a Kafka microservice against a broker that isn't there, closes it after 500ms and
 * prints how long close() took. The test checks the process then exits by itself.
 */
import { Bunavel, Module } from 'bunavel';
import { Transport } from 'bunavel/microservices';
import 'bunavel/microservices/kafka';

@Module({})
class Empty {}

const app = await Bunavel.createMicroservice(Empty, {
  transport: Transport.KAFKA,
  options: { client: { brokers: ['127.0.0.1:1'] } },
});

app.logger = { error() {}, warn() {} };
const listening = app.listen().then(
  () => 'listening',
  (e: Error) => `rejected: ${e.message}`,
);

await Bun.sleep(500);
const started = Date.now();

await app.close();
console.log(JSON.stringify({ closeMs: Date.now() - started, listen: await listening }));
