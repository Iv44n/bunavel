import type { Codec } from '../../interfaces/codec.interface';
import type { KafkaTransportOptions } from '../../interfaces/kafka-options.interface';
import type { ControlPacket } from '../../interfaces/packet.interface';
import type { MessageDispatcher, StreamPeer } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import { nativePeer } from '../../server/stream-flows';
import { decodeBytes } from '../../wire/codec-io';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { baseOptions, consumerOptions } from './kafka-config';
import { kafkaReading, markerHeaders } from './kafka-marker';
import type {
  KafkaPackage,
  MessagesStream,
  PlatformaticConsumer,
  PlatformaticMessage,
  ProducedMessage,
} from './kafka-package';
import { rawHeaders } from './kafka-parser';

/** The topic native clients send their ControlPackets to, keyed by server, by default. */
export const KAFKA_DEFAULT_CONTROL_TOPIC = 'bunavel.control';

/** The control topic of `options` on `wire`: none on the 'nest' wire or with `controlTopic: false`. */
export function controlTopicOf(
  options: KafkaTransportOptions,
  wire: ResolvedWire,
): string | undefined {
  if (wire.wire !== 'native' || options.controlTopic === false) return undefined;

  return options.controlTopic ?? KAFKA_DEFAULT_CONTROL_TOPIC;
}

/**
 * A ControlPacket as a record of the control topic: keyed by the server it is for (its id,
 * told to the client in `flow`), encoded with the codec, with the native marker.
 */
export function controlRecord(
  topic: string,
  serverId: string,
  packet: ControlPacket,
  codec: Codec,
): ProducedMessage {
  const encoded = codec.encode(packet);

  return {
    topic,
    // platformatic's producer writes Buffers only (keys and header names too).
    key: Buffer.from(serverId),
    value: typeof encoded === 'string' ? Buffer.from(encoded) : Buffer.from(encoded),
    headers: new Map(
      Object.entries(markerHeaders(codec)).map(([name, value]) => [Buffer.from(name), value]),
    ),
  };
}

/** ms listen() waits for the control reader to know where it reads from. */
export const CONTROL_READY_TIMEOUT = 5000;
/** ms before a control stream that failed is opened again. */
export const CONTROL_REOPEN_DELAY = 1000;

/**
 * A native server's reader of the control topic. It reads every partition from the end in a
 * consumer group of its own (platformatic consumes through a group only), keeping the records
 * keyed with its id: control traffic is one record per half a credit window, so every server
 * reading all of it costs little. open() resolves once the reader knows its offsets (at most
 * CONTROL_READY_TIMEOUT ms), so a stream started right after listen() is paced. close() leaves
 * the group and deletes it; a server that crashed leaves its (empty, offset-less) group for
 * the broker to expire. Requests of native clients are dispatched with `peer`, whose control
 * address is the server's id; a server whose reader couldn't start (the topic refused) leaves
 * its streams unpaced.
 */
export class KafkaControlReader {
  readonly serverId = `server-${crypto.randomUUID()}`;
  private readonly address = { controlAddress: '' };
  readonly peer: StreamPeer = nativePeer(this.address);
  private consumer: PlatformaticConsumer | undefined;
  private stream: MessagesStream | undefined;
  private cleanup: (() => Promise<void>) | undefined;
  private reopenTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly topic: string,
    private readonly wire: ResolvedWire,
    private readonly logger: ServerLogger,
  ) {}

  /** The reader of a server with these options, if it has a control topic. */
  static of(
    options: KafkaTransportOptions,
    wire: ResolvedWire,
    logger: ServerLogger,
  ): KafkaControlReader | undefined {
    const topic = controlTopicOf(options, wire);

    return topic ? new KafkaControlReader(topic, wire, logger) : undefined;
  }

  async open(
    kafka: KafkaPackage,
    options: KafkaTransportOptions,
    clientId: string,
    groupId: string,
    dispatcher: MessageDispatcher,
  ): Promise<void> {
    const group = `${groupId}-${this.serverId}`;
    const id = `${clientId}-control`;

    this.cleanup = async () => {
      const admin = new kafka.Admin(baseOptions(options, id, false));

      await admin.deleteGroups({ groups: [group] }).catch(() => {});
      await admin.close().catch(() => {});
    };

    try {
      const consumer = (this.consumer = new kafka.Consumer(
        consumerOptions(options, id, group, false),
      ));

      await consumer.metadata({ topics: [this.topic], autocreateTopics: true });
      const { ready } = await this.consume(consumer, dispatcher);

      this.address.controlAddress = this.serverId;

      if (!(await ready))
        this.logger.debug?.(
          `KAFKA: the control topic's reader isn't placed after ${CONTROL_READY_TIMEOUT}ms; streams started now may go on unpaced`,
        );
    } catch (error) {
      this.logger.warn(
        `KAFKA: could not read the control topic "${this.topic}", streamed replies are not paced: ${(error as Error)?.message}`,
      );
      await this.close();
    }
  }

  /**
   * Opens the stream (from the end: control traffic is for streams going on now). `ready`:
   * whether it was placed within CONTROL_READY_TIMEOUT. A stream that fails is
   * opened again (what was sent meanwhile is lost; clients send their credit again).
   */
  private async consume(
    consumer: PlatformaticConsumer,
    dispatcher: MessageDispatcher,
  ): Promise<{ ready: Promise<boolean> }> {
    const stream = await consumer.consume({
      topics: [this.topic],
      autocommit: false,
      mode: 'latest',
    });

    // Closed meanwhile (a reopen racing close()).
    if (this.consumer !== consumer) {
      await stream.close().catch(() => {});

      return { ready: Promise.resolve(false) };
    }

    this.stream = stream;
    const ready = new Promise<boolean>((resolve) => {
      stream.on('offsets', () => resolve(true));
      setTimeout(() => resolve(false), CONTROL_READY_TIMEOUT).unref?.();
    });

    stream.on('error', (error) => {
      this.logger.debug?.(`KAFKA: the control topic's stream failed: ${error.message}`);

      if (this.stream === stream) this.reopen(consumer, dispatcher);
    });
    stream.on('data', (message) => this.receive(message, dispatcher));

    return { ready };
  }

  private reopen(consumer: PlatformaticConsumer, dispatcher: MessageDispatcher): void {
    const old = this.stream;

    this.stream = undefined;
    void old?.close().catch(() => {});
    clearTimeout(this.reopenTimer);
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = undefined;

      if (this.consumer !== consumer) return;

      this.consume(consumer, dispatcher).catch((error: unknown) => {
        this.logger.debug?.(
          `KAFKA: could not read the control topic again; retrying: ${(error as Error)?.message}`,
        );

        if (this.consumer === consumer) this.reopen(consumer, dispatcher);
      });
    }, CONTROL_REOPEN_DELAY);
    this.reopenTimer.unref?.();
  }

  private receive(message: PlatformaticMessage, dispatcher: MessageDispatcher): void {
    if (message.key?.toString() !== this.serverId) return;

    const reading = kafkaReading(this.wire, rawHeaders(message));

    if (reading.kind === 'refused' || !message.value) return;

    try {
      const control = decodeBytes(reading.codec, message.value);

      dispatcher.dispatch(
        control,
        () => ({}),
        () => {},
        undefined,
        undefined,
        this.peer,
      );
    } catch {}
  }

  /** Stops reading, leaves the group and deletes it. */
  async close(): Promise<void> {
    this.address.controlAddress = '';
    clearTimeout(this.reopenTimer);
    this.reopenTimer = undefined;
    const { stream, consumer, cleanup } = this;

    this.stream = undefined;
    this.consumer = undefined;
    this.cleanup = undefined;
    await stream?.close().catch(() => {});
    // Not forced: it leaves the group, which can then be deleted.
    await consumer?.close().catch(() => {});
    await cleanup?.();
  }
}
