import type { QueueDefinition } from './interfaces/queue-definition.interface';
import type { RegisterFlowProducerOptions } from './interfaces/register-flow-producer-options.interface';
import type { RegisterQueueOptions } from './interfaces/register-queue-options.interface';
import type { ResolvedQueueConfig } from './interfaces/resolved-queue-config.interface';
import { QueueRegistry } from './queue.registry';
import { checkQueueName } from './utils/check-queue-name.util';
import { configToken } from './utils/config-token.util';
import { flowProducerToken } from './utils/flow-producer-token.util';
import { queueToken } from './utils/queue-token.util';

/** The providers of `QueueModule.registerQueue()`: one per queue. */
export function createQueueProviders(queues: Array<RegisterQueueOptions | QueueDefinition>) {
  return queues.map((q) => {
    checkQueueName(q.name, 'QueueModule.registerQueue()');
    const options = q as RegisterQueueOptions;

    return {
      provide: queueToken(q.name),
      inject: [configToken(options.configKey), QueueRegistry],
      useFactory: (config: ResolvedQueueConfig, registry: QueueRegistry) =>
        registry.createQueue(options, config),
    };
  });
}

/** The providers of `QueueModule.registerFlowProducer()`: one per flow producer. */
export function createFlowProducerProviders(producers: RegisterFlowProducerOptions[]) {
  return producers.map((p) => {
    if (typeof p.name !== 'string' || p.name === '')
      throw new TypeError('QueueModule.registerFlowProducer(): name must be a non-empty string');

    return {
      provide: flowProducerToken(p.name),
      inject: [configToken(p.configKey), QueueRegistry],
      useFactory: (config: ResolvedQueueConfig, registry: QueueRegistry) =>
        registry.createFlowProducer(p.name, config, p),
    };
  });
}
