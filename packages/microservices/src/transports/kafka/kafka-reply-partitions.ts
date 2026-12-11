import type { GroupAssignment, GroupMember, PartitionAssigner } from './kafka-package';

/**
 * A member's reply partitions as userData for the group (`protocolsMetadata`): the leader's
 * assigner reads them to keep each member's reply partition where it is.
 */
export function encodeReplyPartitions(lowest: ReadonlyMap<string, number>): Buffer {
  return Buffer.from(JSON.stringify(Object.fromEntries(lowest)));
}

function replyPartitionsOf(member: GroupMember | undefined): Record<string, unknown> {
  if (!member?.metadata?.length) return {};

  try {
    const parsed: unknown = JSON.parse(member.metadata.toString());

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The client group's assigner. A reply goes to the lowest partition of its reply topic that
 * the sending client is assigned (`kafka_replyPartition`), so every member needs a partition
 * of every reply topic, and a rebalance must not change a member's lowest one (the requests
 * waiting on it would fail). Per topic:
 * 1. each member keeps the reply partition it had (from its userData);
 * 2. members without one get the lowest free partitions;
 * 3. the other partitions go round to members whose reply partition is lower, so no one's
 *    lowest moves; a partition below every member's stays unassigned (no reply goes there).
 * A member gets none when a topic has fewer partitions than the group has members: its
 * requests on that topic fail.
 */
export const replyPartitionAssigner: PartitionAssigner = (_current, members, topics, metadata) => {
  const ids = [...members.keys()].sort();
  const out = new Map(ids.map((id) => [id, new Map<string, GroupAssignment>()]));

  const give = (id: string, topic: string, partition: number) => {
    const assignments = out.get(id)!;
    let entry = assignments.get(topic);

    if (!entry) assignments.set(topic, (entry = { topic, partitions: [] }));

    entry.partitions.push(partition);
  };

  for (const topic of [...topics].sort()) {
    const count = metadata.topics.get(topic)?.partitionsCount ?? 0;
    const eligible = ids.filter((id) => members.get(id)?.topics?.includes(topic) ?? true);
    const reply = new Map<string, number>();
    const taken = new Set<number>();

    for (const id of eligible) {
      const previous = replyPartitionsOf(members.get(id))[topic];

      if (typeof previous !== 'number' || previous < 0 || previous >= count || taken.has(previous))
        continue;

      reply.set(id, previous);
      taken.add(previous);
    }

    const free = Array.from({ length: count }, (_, p) => p).filter((p) => !taken.has(p));

    for (const id of eligible) {
      if (reply.has(id) || free.length === 0) continue;

      const partition = free.shift()!;

      reply.set(id, partition);
      taken.add(partition);
    }

    for (const [id, partition] of reply) give(id, topic, partition);

    let turn = 0;

    for (const partition of free) {
      const above = eligible.filter((id) => (reply.get(id) ?? Infinity) < partition);

      if (above.length > 0) give(above[turn++ % above.length]!, topic, partition);
    }
  }

  for (const assignments of out.values())
    for (const entry of assignments.values()) entry.partitions.sort((a, b) => a - b);

  return ids.map((memberId) => ({ memberId, assignments: out.get(memberId)! }));
};

/** The lowest partition this member is assigned of each topic. */
export function lowestPartitions(assignments: GroupAssignment[]): Map<string, number> {
  const out = new Map<string, number>();

  for (const { topic, partitions } of assignments)
    if (partitions.length > 0) out.set(topic, Math.min(...partitions));

  return out;
}

/** Whether `partition` of `topic` is among `assignments`. */
export function isAssigned(
  assignments: GroupAssignment[],
  topic: string,
  partition: number,
): boolean {
  return assignments.some((a) => a.topic === topic && a.partitions.includes(partition));
}
