import type { FlowProducer } from 'bullmq';
import { InjectionToken } from '@bunavel/core';

const flowTokens = new Map<string, InjectionToken<FlowProducer>>();

/** Injection token of a flow producer registered with `QueueModule.registerFlowProducer({ name })`. */
export function flowProducerToken(name: string): InjectionToken<FlowProducer> {
  let token = flowTokens.get(name);

  if (!token) flowTokens.set(name, (token = new InjectionToken(`FlowProducer(${name})`)));

  return token;
}
