import type { QueueClient } from '../queue.types';

export interface RegisterFlowProducerOptions {
  name: string;
  configKey?: string;
  prefix?: string;
  client?: QueueClient;
}
