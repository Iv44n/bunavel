import type { ControlPacket } from '../../interfaces/packet.interface';
import type { MessageDispatcher, ReplyFn } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import { nativePeer } from '../../server/stream-flows';
import { decodeBytes, toBuffer } from '../../wire/codec-io';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { markOf, markRmq, rmqReading } from './rmq-marker';
import { markEnvelope, marksEnvelope, readEnvelope } from '../../wire/wire-marker';
import type { ChannelWrapper, ConnectionManager } from './rmq-package';

const noReply: ReplyFn = () => {};

/**
 * A server's own queue for the ControlPackets of the streamed replies its clients pace: the
 * request queue is shared by every server, so a cancel sent there could reach another one.
 * Server-named, exclusive and removed with the connection, on a channel of its own (a
 * broker refusing it closes that channel, not the one consuming requests). Its name is
 * the `controlAddress` told to clients; until it exists (or if the broker refuses it),
 * streams are not paced.
 */
export class RmqControlQueue {
  /** The peer flows are keyed by; its address follows the queue across reconnects. */
  readonly peer = { controlAddress: '' };
  /** The same, for native clients: they always pace. */
  private readonly native = nativePeer(this.peer);
  private channel: ChannelWrapper | undefined;

  constructor(
    private readonly dispatcher: MessageDispatcher,
    private readonly logger: ServerLogger,
    private readonly wire: ResolvedWire,
  ) {}

  /** The peer to dispatch requests with (of a native client or not), once the queue exists. */
  current(native = false): { readonly controlAddress: string } | undefined {
    if (!this.peer.controlAddress) return undefined;

    return native ? this.native : this.peer;
  }

  open(manager: ConnectionManager): void {
    const channel = (this.channel = manager.createChannel({
      json: false,
      setup: async (ch) => {
        this.peer.controlAddress = '';
        const { queue } = await ch.assertQueue('', {
          exclusive: true,
          autoDelete: true,
          durable: false,
        });

        await ch.consume(
          queue,
          (message) => {
            if (!message) return;

            const reading = rmqReading(this.wire, message.properties);

            if (reading.kind === 'refused') return;

            try {
              const control = decodeBytes(reading.codec, message.content);
              const read = readEnvelope(this.wire, reading, control);

              this.dispatcher.dispatch(
                control,
                () => ({}),
                noReply,
                undefined,
                undefined,
                read.kind === 'native' ? this.native : this.peer,
              );
            } catch {}
          },
          { noAck: true },
        );
        this.peer.controlAddress = queue;
      },
    }));

    channel.on('error', (error) =>
      this.logger.debug?.(
        `RMQ: no control queue, streamed replies are not paced: ${(error as Error).message}`,
      ),
    );
  }

  async close(): Promise<void> {
    this.peer.controlAddress = '';
    const channel = this.channel;

    this.channel = undefined;
    await channel?.close().catch(() => {});
  }
}

/** Client: a ControlPacket to the queue the server named (best effort). */
export function sendControl(
  channel: ChannelWrapper | undefined,
  packet: ControlPacket,
  address: string | undefined,
  wire: ResolvedWire,
): void {
  if (!channel || !address) return;

  try {
    const content = toBuffer(
      wire.codec.encode(marksEnvelope(wire) ? markEnvelope(packet) : packet),
    );
    const options = markRmq({}, markOf(wire));

    Promise.resolve(channel.sendToQueue(address, content, options)).catch(() => {});
  } catch {}
}
