import {
  Transport,
  type KafkaClientOptions,
  type KafkaMicroserviceOptions,
} from 'bunavel/microservices';
import { CatsPatterns } from '../cats/cats.patterns';
// Registers Transport.KAFKA. Both the service and the HTTP app's client import this file.
import 'bunavel/microservices/kafka';

/** Where events go once their handler failed `run.maxRetries` times. */
export const DEAD_LETTER_TOPIC = 'sample-19.cats.adopted.dead';

/** The consumer groups, as the transport names them (`groupId` plus `-server` / `-client`). */
export const CONSUMER_GROUPS = ['sample-19-cats-server', 'sample-19-shelter-client'];

/** Read when called, so a test can point both sides at its own broker. */
function brokers() {
  return (process.env.KAFKA_BROKERS ?? 'localhost:9092').split(',');
}

export function catsServerOptions(): KafkaMicroserviceOptions {
  return {
    transport: Transport.KAFKA,
    options: {
      client: { brokers: brokers(), clientId: 'sample-19-cats' },
      // Instances of the service in one group share the topics' partitions. The transport
      // appends `-server`: the group is `sample-19-cats-server`.
      consumer: { groupId: 'sample-19-cats' },
      // A failing event is retried 3 times, then sent to the dead-letter topic and committed.
      run: { maxRetries: 3, deadLetterTopic: DEAD_LETTER_TOPIC },
    },
  };
}

export function catsClientOptions(): KafkaClientOptions {
  return {
    transport: Transport.KAFKA,
    options: {
      client: { brokers: brokers(), clientId: 'sample-19-shelter' },
      // The transport appends `-client`: the group is `sample-19-shelter-client`.
      consumer: { groupId: 'sample-19-shelter' },
      // The reply topics (`<pattern>.reply`) to subscribe to when the client connects.
      subscribeToResponseOf: [CatsPatterns.create, CatsPatterns.find, CatsPatterns.list],
    },
    timeout: 10_000,
  };
}
