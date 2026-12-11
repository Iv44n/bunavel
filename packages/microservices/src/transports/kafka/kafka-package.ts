/*
 * @platformatic/kafka is an optional peer, loaded with import() the first time a Kafka server
 * or client connects. The shapes below are what the transport uses of it, so this package
 * typechecks (its sources ship as .ts) without it installed.
 */

/** A record as platformatic's consumer stream yields it (no deserializers: all Buffers). */
export interface PlatformaticMessage {
  key: Buffer | undefined;
  value: Buffer | undefined;
  headers: Map<Buffer, Buffer>;
  /** Every header in order, repeated keys included. */
  headerEntries: Array<[Buffer, Buffer | undefined]>;
  topic: string;
  partition: number;
  offset: bigint;
  timestamp: bigint;
  leaderEpoch: number;
  commit(): void | Promise<void>;
}

export interface GroupAssignment {
  topic: string;
  partitions: number[];
}

/** What the group leader's assigner gets for each member. */
export interface GroupMember {
  memberId: string;
  topics?: string[];
  /** The member's userData (`protocolsMetadata`). */
  metadata?: Buffer | null;
}

export interface ClusterMetadata {
  topics: Map<string, { partitionsCount: number }>;
}

export type PartitionAssigner = (
  current: string,
  members: Map<string, GroupMember>,
  topics: Set<string>,
  metadata: ClusterMetadata,
) => Array<{ memberId: string; assignments: Map<string, GroupAssignment> }>;

export interface MessagesStream {
  on(event: 'data', listener: (message: PlatformaticMessage) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'close' | 'end' | 'offsets', listener: () => void): this;
  pause(): this;
  resume(): this;
  isPaused(): boolean;
  close(): Promise<void>;
  readonly destroyed: boolean;
  readonly closed: boolean;
  /** Records fetched and not emitted yet. */
  readonly readableLength: number;
  /** Per `topic:partition`, the last committed offset, or where reading started. */
  readonly offsetsCommitted?: ReadonlyMap<string, bigint>;
}

interface EventSource {
  on(event: string, listener: (...args: never[]) => void): unknown;
  removeAllListeners(event?: string): unknown;
}

export interface PlatformaticConsumer extends EventSource {
  readonly memberId: string | null;
  readonly generationId: number;
  readonly assignments: GroupAssignment[] | null;
  consume(options: Record<string, unknown>): Promise<MessagesStream>;
  metadata(options: {
    topics: string[];
    autocreateTopics?: boolean;
    forceUpdate?: boolean;
    retries?: number;
  }): Promise<unknown>;
  /** Latest offsets (the next to be written) per topic, by partition. */
  listOffsets(options: { topics: string[] }): Promise<Map<string, bigint[]>>;
  /** Committed offsets per topic, by partition (-1 for none). */
  listCommittedOffsets(options: { topics: GroupAssignment[] }): Promise<Map<string, bigint[]>>;
  commit(options: {
    offsets: Array<{ topic: string; partition: number; offset: bigint; leaderEpoch: number }>;
  }): Promise<void>;
  isConnected(): boolean;
  close(force?: boolean): Promise<void>;
}

export interface ProducedMessage {
  topic: string;
  key?: Buffer | string;
  value?: Buffer | string | null;
  headers?: Map<Buffer | string, Buffer | string>;
  partition?: number;
  timestamp?: bigint;
}

export interface PlatformaticProducer extends EventSource {
  send(options: { messages: ProducedMessage[]; [option: string]: unknown }): Promise<unknown>;
  metadata(options: {
    topics: string[];
    autocreateTopics?: boolean;
    forceUpdate?: boolean;
    retries?: number;
  }): Promise<unknown>;
  listApis(): Promise<unknown>;
  isConnected(): boolean;
  close(force?: boolean): Promise<void>;
}

/** platformatic's Admin: the part the transport uses (deleting a server's control group). */
export interface PlatformaticAdmin {
  deleteGroups(options: { groups: string[] }): Promise<void>;
  close(): Promise<void>;
}

export interface KafkaPackage {
  Consumer: new (options: Record<string, unknown>) => PlatformaticConsumer;
  Producer: new (options: Record<string, unknown>) => PlatformaticProducer;
  Admin: new (options: Record<string, unknown>) => PlatformaticAdmin;
}

let loaded: Promise<KafkaPackage> | undefined;

/** Loads @platformatic/kafka, with an error naming it when it isn't installed. */
export function loadKafka(): Promise<KafkaPackage> {
  return (loaded ??= (async () => {
    try {
      // @ts-ignore optional peer, may not be installed
      const pkg = (await import('@platformatic/kafka')) as Partial<KafkaPackage> & {
        default?: KafkaPackage;
      };

      return typeof pkg.Consumer === 'function' ? (pkg as KafkaPackage) : pkg.default!;
    } catch (error) {
      throw new Error(
        'The Kafka transport needs @platformatic/kafka: bun add @platformatic/kafka',
        {
          cause: error,
        },
      );
    }
  })().catch((error: unknown) => {
    loaded = undefined;
    throw error;
  }));
}
