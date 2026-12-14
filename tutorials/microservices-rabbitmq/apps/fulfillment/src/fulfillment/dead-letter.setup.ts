import { Injectable, type OnModuleInit } from 'bunavel';
import { connect } from 'amqplib';
import { rmqConfig } from '@app/contracts';

/**
 * Declares the dead-letter queue before the worker starts consuming. The broker drops a
 * dead-lettered message when no queue is bound to its routing key, so it must exist first.
 */
@Injectable()
export class DeadLetterSetup implements OnModuleInit {
  async onModuleInit() {
    const { urls, deadLetterQueue } = rmqConfig();
    const connection = await connect(urls[0]!);

    try {
      const channel = await connection.createChannel();

      // Bounded, so a flood of failures can't fill the broker: a week, 10,000 messages at most.
      await channel.assertQueue(deadLetterQueue, {
        durable: true,
        messageTtl: 7 * 24 * 60 * 60 * 1000,
        maxLength: 10_000,
      });
    } finally {
      await connection.close();
    }
  }
}
