import type { GroupAssignment, MessagesStream, PlatformaticConsumer } from './kafka-package';
import { PartitionQueues } from './kafka-partitions';

/**
 * Before a consumer stream is opened again: an assigned partition with no committed offset
 * would start over at its fallback (the log end, without `fromBeginning`), skipping what was
 * fetched but not handled yet. Commit where it has to start instead: `taken` (from the
 * queues: the oldest record not done) or, for a partition nothing was taken from yet, where
 * the old stream started (`started`, platformatic's `topic:partition` keys).
 */
export async function pinPositions(
  consumer: PlatformaticConsumer,
  taken: Map<string, bigint>,
  started: ReadonlyMap<string, bigint> | undefined,
): Promise<void> {
  const assigned = (consumer.assignments ?? []).filter((a) => a.partitions.length > 0);

  if (assigned.length === 0) return;

  const wanted: GroupAssignment[] = [];
  const at = new Map<string, bigint>();

  for (const { topic, partitions } of assigned) {
    const known: number[] = [];

    for (const partition of partitions) {
      const position =
        taken.get(PartitionQueues.key(topic, partition)) ?? started?.get(`${topic}:${partition}`);

      if (position === undefined || position < 0n) continue;

      at.set(PartitionQueues.key(topic, partition), position);
      known.push(partition);
    }

    if (known.length > 0) wanted.push({ topic, partitions: known });
  }

  if (wanted.length === 0) return;

  const committed = await consumer.listCommittedOffsets({ topics: wanted });
  const offsets: Array<{ topic: string; partition: number; offset: bigint; leaderEpoch: number }> =
    [];

  for (const { topic, partitions } of wanted) {
    const commits = committed.get(topic) ?? [];

    for (const partition of partitions) {
      if ((commits[partition] ?? -1n) >= 0n) continue;

      const offset = at.get(PartitionQueues.key(topic, partition))!;

      offsets.push({ topic, partition, offset, leaderEpoch: -1 });
    }
  }

  if (offsets.length > 0) await consumer.commit({ offsets });
}

/**
 * Where `stream` started reading each partition: platformatic's `offsetsCommitted` once it
 * opens, then, on each group join ('offsets'), only partitions newly assigned are added (it
 * rebuilds that map from the current fetch positions, past records still buffered).
 */
export function trackStarts(stream: MessagesStream): Map<string, bigint> {
  const starts = new Map<string, bigint>(stream.offsetsCommitted ?? []);

  stream.on('offsets', () => {
    const now = stream.offsetsCommitted ?? new Map<string, bigint>();

    for (const key of starts.keys()) if (!now.has(key)) starts.delete(key);

    for (const [key, offset] of now) if (!starts.has(key)) starts.set(key, offset);
  });

  return starts;
}

/** Per partition, the earlier of the positions in `a` and `b`. */
export function earliest(
  a: ReadonlyMap<string, bigint>,
  b: ReadonlyMap<string, bigint>,
): Map<string, bigint> {
  const out = new Map(a);

  for (const [key, position] of b) {
    const other = out.get(key);

    if (other === undefined || position < other) out.set(key, position);
  }

  return out;
}
