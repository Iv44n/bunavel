/** PartitionQueues across rebalances, without a broker: records fetched before one. */
import { expect, test } from 'bun:test';
import {
  PartitionQueues,
  type Delivery,
} from '../packages/microservices/src/transports/kafka/kafka-partitions';

const key = PartitionQueues.key;
const msg = (partition: number, offset: number) =>
  ({ topic: 't', partition, offset: BigInt(offset) }) as unknown as Delivery['message'];

function harness() {
  const ran: string[] = [];
  const committed: string[] = [];
  let gate: Array<() => void> = [];
  const state = { buffered: 0, hold: false };
  const queues = new PartitionQueues({
    maxBuffered: 100,
    concurrency: Infinity,
    retryInitial: 1,
    retryMax: 1,
    pause() {},
    resume() {},
    refetch() {},
    sourceBuffered: () => state.buffered,
    async handle(d) {
      const id = `${d.message.partition}:${d.message.offset}`;

      ran.push(id);

      if (state.hold) await new Promise<void>((r) => gate.push(r));

      if (d.owned()) committed.push(id);

      return 'done';
    },
  });

  const release = async () => {
    state.hold = false;

    for (const r of gate.splice(0)) r();

    await Bun.sleep(5);
  };

  return { queues, ran, committed, state, release };
}

const set = (...parts: number[]) => new Set(parts.map((p) => key('t', p)));

test('records fetched before a rebalance are not taken for a partition that moved away', async () => {
  const h = harness();

  h.queues.retain(set(0, 1));
  h.state.hold = true;
  h.queues.push(msg(0, 0)); // running, held
  h.queues.push(msg(0, 1)); // queued
  // The source still holds 0:2, 0:3 and 1:0 when partition 0 moves to another member.
  h.state.buffered = 3;
  h.queues.retain(set(1));
  h.queues.push(msg(0, 2));
  h.queues.push(msg(0, 3));
  h.queues.push(msg(1, 0));
  await h.release();
  expect(h.ran).toEqual(['0:0', '1:0']);
  expect(h.committed).toEqual(['1:0']); // 0:0 ran across the revoke: not committed
});

test('...nor when the partition has come back by the time they are emitted', async () => {
  const h = harness();

  h.queues.retain(set(0, 1));
  h.state.hold = true;
  h.queues.push(msg(0, 0));
  h.queues.push(msg(0, 1));
  h.state.buffered = 3; // 0:2, 0:3, 1:0 fetched, not emitted
  h.queues.retain(set(1)); // partition 0 moves away
  h.queues.retain(set(0, 1)); // and comes back before the source emitted them
  h.queues.push(msg(0, 2)); // stale: must not be taken (the refetch starts at the commit, 0:0)
  h.queues.push(msg(0, 3));
  h.queues.push(msg(1, 0)); // owned all along: taken

  for (const o of [0, 1, 2, 3, 4]) h.queues.push(msg(0, o)); // read again from the committed offset

  await h.release();
  await Bun.sleep(20);
  // Every record of partition 0 runs under the new ownership, in order, none skipped.
  expect(h.committed.filter((id) => id.startsWith('0:'))).toEqual([
    '0:0',
    '0:1',
    '0:2',
    '0:3',
    '0:4',
  ]);
  expect(h.committed).toContain('1:0');
});

test('a record of a partition that is not assigned is never taken', async () => {
  const h = harness();

  h.queues.retain(set(1));
  h.queues.push(msg(0, 5));
  h.queues.push(msg(1, 0));
  await Bun.sleep(5);
  expect(h.ran).toEqual(['1:0']);
});
