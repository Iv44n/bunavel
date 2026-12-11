/**
 * The handlers the Kafka test files share. Each file gets topics of its own (`prefix`): a
 * file drops its topics when it ends, while the next file may already be running.
 */
import { Controller, Module } from 'bunavel';
import {
  EventPattern,
  KafkaContext,
  KafkaRetriableException,
  MessagePattern,
  RpcException,
} from 'bunavel/microservices';
import { topic } from './kafka-helpers';

export function kafkaHandlers(prefix: string) {
  const T = {
    sum: topic(`${prefix}-sum`),
    count: topic(`${prefix}-count`),
    fail: topic(`${prefix}-fail`),
    num: topic(`${prefix}-num`),
    ctx: topic(`${prefix}-ctx`),
    slow: topic(`${prefix}-slow`),
    retry: topic(`${prefix}-retry`),
    big: topic(`${prefix}-big`),
    nothing: topic(`${prefix}-nothing`),
    ev: topic(`${prefix}-ev`),
    evFail: topic(`${prefix}-ev-fail`),
    evRetry: topic(`${prefix}-ev-retry`),
    wire: topic(`${prefix}-wire`),
    auto: topic(`${prefix}-auto`),
  };
  const events: unknown[] = [];
  const attempts: Record<string, number> = {};
  const bump = (key: string) => (attempts[key] = (attempts[key] ?? 0) + 1);
  // Each test's server reads its topics from the start, so events of earlier tests come again:
  // a test looks for its own.
  const seenEvent = (event: object) =>
    events.some((e) => JSON.stringify(e) === JSON.stringify(event));

  @Controller()
  class Handlers {
    @MessagePattern(T.sum)
    sum(data: number[]) {
      return { sum: data.reduce((a, b) => a + b, 0) };
    }
    @MessagePattern(T.count)
    async *count(n: number) {
      for (let i = 0; i < n; i++) yield { i };
    }
    @MessagePattern(T.fail)
    fail() {
      throw new RpcException({ code: 'NOPE' });
    }
    @MessagePattern(T.num)
    num() {
      return 42;
    }
    @MessagePattern(T.ctx)
    ctx(_data: unknown, ctx: KafkaContext) {
      const m = ctx.getMessage();

      return {
        topic: ctx.getTopic(),
        partition: ctx.getPartition(),
        key: m.key,
        value: m.value,
        tenant: m.headers['x-tenant'],
        offset: typeof m.offset,
        metadata: ctx.getMetadata()['x-tenant'],
        consumer: typeof ctx.getConsumer().on,
        producer: typeof ctx.getProducer().send,
        heartbeat: typeof ctx.getHeartbeat(),
      };
    }
    @MessagePattern(T.slow)
    async slow(ms: number) {
      await Bun.sleep(Number(ms));

      return 'late';
    }
    @MessagePattern(T.retry)
    retry(data: { id: string }) {
      if (bump(`retry:${data.id}`) === 1) throw new KafkaRetriableException('try again');

      return `ok after ${attempts[`retry:${data.id}`]}`;
    }
    @MessagePattern(T.big)
    big(n: number) {
      return 'x'.repeat(Number(n));
    }
    @MessagePattern(T.nothing)
    nothing() {
      return undefined;
    }
    @MessagePattern(T.wire)
    wire(data: unknown) {
      return { echo: data };
    }
    @MessagePattern(T.auto)
    auto() {
      return 'auto';
    }
    @EventPattern(T.ev)
    ev(data: unknown) {
      events.push(data);
    }
    @EventPattern(T.evFail)
    evFail(data: { id: string }) {
      if (bump(`evFail:${data.id}`) < 3) throw new Error('flaky');

      events.push(['evFail', data.id]);
    }
    @EventPattern(T.evRetry)
    evRetry(data: { id: string }) {
      if (bump(`evRetry:${data.id}`) < 2) throw new KafkaRetriableException('later');

      events.push(['evRetry', data.id]);
    }
  }
  @Module({ controllers: [Handlers] })
  class HandlersModule {}

  // The topics with a @MessagePattern handler.
  const reqTopics = Object.values(T).filter((t) => !t.includes('.ev'));

  return { T, events, attempts, seenEvent, HandlersModule, reqTopics };
}
