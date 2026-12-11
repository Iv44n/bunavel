import type { KafkaTransportOptions } from '../../interfaces/kafka-options.interface';
import { KAFKA_DEFAULT_MAX_BUFFERED } from './kafka.constants';
import type { GroupAssignment } from './kafka-package';
import { PartitionQueues } from './kafka-partitions';
import { earliest } from './kafka-positions';
import type { ReplyWindow } from './kafka-reply-window';

/** Group timings (shorter than platformatic's defaults, so a dead member is noticed sooner). */
export const GROUP_DEFAULTS = {
  sessionTimeout: 30_000,
  rebalanceTimeout: 60_000,
  heartbeatInterval: 3000,
};

/**
 * The server's consumer stream: its topics, committed by hand, from the committed offsets (or,
 * for a partition without one, the start or the end).
 */
export function serverStreamOptions(o: KafkaTransportOptions, routes: readonly string[]) {
  return {
    topics: [...routes],
    autocommit: false,
    mode: 'committed',
    fallbackMode: o.subscribe?.fromBeginning ? 'earliest' : 'latest',
    highWaterMark: Math.max(1, Math.min(o.maxBufferedMessages ?? KAFKA_DEFAULT_MAX_BUFFERED, 1024)),
  } as const;
}

/** The partitions of `assignments`, as PartitionQueues keys. */
export function assignedKeys(assignments: GroupAssignment[]): Set<string> {
  const keys = new Set<string>();

  for (const { topic, partitions } of assignments)
    for (const partition of partitions) keys.add(PartitionQueues.key(topic, partition));

  return keys;
}

/**
 * Where a restream reads each partition again: its oldest record not done, and not past one
 * whose reply is still on its way (held by the reply window).
 */
export function restartAt(
  queues: PartitionQueues,
  window: ReplyWindow | undefined,
): Map<string, bigint> {
  return earliest(queues.positions(), window?.held() ?? new Map());
}
