import { connect, type GetMessage } from 'amqplib';
import { rmqConfig } from '@app/contracts';

// Lists the messages in the dead-letter queue without removing them: each is taken, printed,
// and put back. Run it with `bun run dead-letters`.
const { urls, deadLetterQueue } = rmqConfig();
const connection = await connect(urls[0]!);
const channel = await connection.createChannel();
const taken: GetMessage[] = [];
let message = await channel.get(deadLetterQueue);

while (message) {
  const { pattern, data } = JSON.parse(message.content.toString());
  const reason = message.properties.headers?.['x-first-death-reason'];

  console.log(`${pattern} (${reason}): ${JSON.stringify(data)}`);
  taken.push(message);
  message = await channel.get(deadLetterQueue);
}

// Put them back: the broker returns each to its place in the queue.
for (const dead of taken) channel.nack(dead, false, true);

console.log(`${taken.length} message(s) in ${deadLetterQueue}`);
await connection.close();
